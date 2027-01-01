import { Injectable, Logger } from '@nestjs/common';
import type { SalesChannel } from '@packages/event-contracts/streams';
import { CoreSalesOrderLookupClient } from '../clients/core-sales-order-lookup.client';
import type { MarketOrder } from '../order-collection/channel-order-source.interface';
import { PollingChangeHashService } from '../polling-change-hash.service';
import { MarketStockRepository, type UnsettledLine } from './market-stock.repository';

/** 수집하지 않은 주문에서 이미 끝난 줄을 봤다는 기록(`polling_change_hashes`) — 같은 주문을 여러 주기 다시 읽는다. */
const ENDED_LINES_SEEN = 'market_order_ended_lines';
/**
 * 사라진 주문은 한 번에 이만큼만 조회한다. 취소된 주문의 조회는 400 이라 제한기가 오류로 센다 — 몰아서 읽으면
 * 5초에 8건을 채워 주문 수집까지 멈춘다.
 * 재고 거절이 5초에 3건까지 들므로 4 + 3 < 8 이 되게 4 로 둔다.
 */
const MAX_VANISHED_READS = 4;
/** 사라진 주문을 조회하다 이만큼 실패하면 그 주기는 그만둔다 — 채널이 아플 때 호출을 쌓지 않는다. */
const MAX_VANISHED_READ_FAILURES = 3;

/**
 * 마켓은 팔았는데 core 는 아직 모르는 수량을 남기고 지운다 (#1246, 설계 §5.2). 마켓에 재고를 보낼 때 이만큼 뺀다.
 * 네이버·쿠팡 주문을 읽는 모든 길(수집 주기, 처리 실패 재시도, 격리 풀기, 즉시 끌어오기)이 부른다.
 */
@Injectable()
export class MarketOrderTracker {
  private readonly logger = new Logger(MarketOrderTracker.name);
  /** 대상을 다 못 본 채널의 마지막 조회 주문번호 — 다음에는 그 뒤부터 본다. */
  private readonly resumeAfter = new Map<SalesChannel, string>();

  constructor(
    private readonly repository: MarketStockRepository,
    private readonly coreOrders: CoreSalesOrderLookupClient,
    private readonly seen: PollingChangeHashService,
  ) {}

  /**
   * 이번에 본 주문을 남긴다. **주문을 처리하기 전에** 불러야 한다 — 매핑이 있는데 남긴 줄이 없으면 이미 core 에
   * 들어간 주문으로 보는데, 매핑은 처리할 때 생긴다.
   */
  async observe(channel: SalesChannel, orders: readonly MarketOrder[]): Promise<void> {
    if (orders.length === 0) return;
    await this.repository.rememberParents(channel, parentsOf(orders));

    const externalOrderIds = orders.map((order) => order.externalOrderId);
    const [collected, recorded] = await Promise.all([
      this.repository.collectedOrderIds(channel, externalOrderIds),
      this.repository.unsettledLines(channel, externalOrderIds),
    ]);

    const resend: string[] = [];
    const rewrites: { externalOrderId: string; lines: UnsettledLine[]; handledOutside: boolean }[] = [];
    const endedLines: { externalOrderId: string; hash: string }[] = [];
    for (const order of orders) {
      const { externalOrderId } = order;
      const isCollected = collected.has(externalOrderId);
      const before = recorded.get(externalOrderId) ?? [];
      if (isCollected && before.length === 0) continue;

      const lines = unsettledLinesOf(order, isCollected);
      const changedItemIds = changedItemIdsOf(before, lines);
      if (changedItemIds.length > 0) {
        const handledOutside = !isCollected && lines.length === 0 && wasHandledInChannel(order);
        rewrites.push({ externalOrderId, lines, handledOutside });
      }
      resend.push(...changedItemIds);

      if (before.length === 0) {
        const ended = await this.newlyEndedItemIds(channel, order);
        if (ended) {
          resend.push(...ended.itemIds);
          endedLines.push({ externalOrderId, hash: ended.hash });
        }
      }
    }

    // 표시가 먼저다 — 줄이나 «봤다»를 먼저 쓰면 표시가 실패했을 때 다음 주기는 바뀐 것이 없다고 본다.
    if (resend.length > 0) await this.repository.requestResend(channel, resend, new Date());
    for (const { externalOrderId, lines, handledOutside } of rewrites) {
      await this.repository.replaceUnsettled(channel, externalOrderId, lines);
      // core 는 이 출고를 모른다 — 줄을 지우면 마켓 수량이 그만큼 다시 는다.
      if (handledOutside) {
        this.logger.warn(
          `[${channel}] 채널에서 이미 처리돼 더는 빼지 않는다. 우리 창고에서 나갔다면 core 재고를 손으로 맞춘다: ${externalOrderId}`,
        );
      }
    }
    for (const { externalOrderId, hash } of endedLines) {
      await this.seen.upsert(channel, ENDED_LINES_SEEN, externalOrderId, hash);
    }
  }

  /**
   * 우리가 보기 전에 이미 취소된 줄. 남긴 줄과 비교할 수 없고 core 로 나가는 이벤트도 없어 따로 본다 — 그사이 마켓은
   * 재고를 뺐다가 되돌렸다. 처음 볼 때만 돌려준다.
   */
  private async newlyEndedItemIds(
    channel: SalesChannel,
    { externalOrderId, lines }: MarketOrder,
  ): Promise<{ itemIds: string[]; hash: string } | null> {
    const itemIds = [
      ...new Set(lines.filter((line) => line.unsettledQuantity <= 0).map((line) => line.channelItemId)),
    ].sort();
    if (itemIds.length === 0) return null;
    const hash = this.seen.computeHash(itemIds);
    const seenHash = await this.seen.getStoredHash(channel, ENDED_LINES_SEEN, externalOrderId);
    return seenHash === hash ? null : { itemIds, hash };
  }

  /** 새 변화가 core 로 나간 주문의 상품을 다시 보내게 한다. 취소가 승인되면 마켓이 재고를 스스로 되돌린다. */
  async requestResend(
    channel: SalesChannel,
    orders: readonly MarketOrder[],
    changedOrderIds: ReadonlySet<string>,
  ): Promise<void> {
    const channelItemIds = orders
      .filter((order) => changedOrderIds.has(order.externalOrderId))
      .flatMap((order) => order.lines.map((line) => line.channelItemId));
    if (channelItemIds.length > 0) await this.repository.requestResend(channel, channelItemIds, new Date());
  }

  /**
   * 남겨 둔 주문이 이번 주기의 채널 목록에 없으면 하나씩 조회해 다시 본다. 격리해 둔 주문을 사람이 채널에서 바로
   * 출고하면 목록에 다시 나오지 않아, 이 길이 없으면 그 수량을 영원히 뺀다. 지울지는 `observe` 가 정한다.
   * 수집한 주문은 core 가 알 때까지 `settleKnown` 이 맡는다.
   */
  async settleVanished(
    channel: SalesChannel,
    seenOrderIds: ReadonlySet<string>,
    read: (externalOrderId: string) => Promise<MarketOrder>,
  ): Promise<{ released: string[]; failed: { externalOrderId: string; error: string }[] }> {
    const unseen = [...(await this.repository.unsettledLines(channel)).keys()].filter((id) => !seenOrderIds.has(id));
    const collected = await this.repository.collectedOrderIds(channel, unseen);

    const targets = this.resumed(channel, unseen.filter((id) => !collected.has(id)).sort());

    const observed: string[] = [];
    const failed: { externalOrderId: string; error: string }[] = [];
    let readCount = 0;
    for (const externalOrderId of targets.slice(0, MAX_VANISHED_READS)) {
      readCount += 1;
      let order: MarketOrder;
      try {
        order = await read(externalOrderId);
      } catch (error) {
        failed.push({ externalOrderId, error: error instanceof Error ? error.message : String(error) });
        if (failed.length >= MAX_VANISHED_READ_FAILURES) break;
        continue;
      }
      await this.observe(channel, [order]);
      observed.push(externalOrderId);
    }

    if (readCount < targets.length) this.resumeAfter.set(channel, targets[readCount - 1]);
    else this.resumeAfter.delete(channel);

    if (observed.length === 0) return { released: [], failed };
    // 그사이 수집된 주문은 줄이 남는다 — 실제로 지워졌는지는 읽어서 확인한다.
    const remaining = await this.repository.unsettledLines(channel, observed);
    return { released: observed.filter((id) => !remaining.has(id)), failed };
  }

  /** 정렬된 대상을 지난번에 그만둔 자리 다음부터 한 바퀴 돌게 한다 — 늘 실패하는 주문이 뒤를 막지 않게. */
  private resumed(channel: SalesChannel, sorted: string[]): string[] {
    const after = this.resumeAfter.get(channel);
    if (after === undefined) return sorted;
    const start = sorted.findIndex((id) => id > after);
    return start < 0 ? sorted : [...sorted.slice(start), ...sorted.slice(0, start)];
  }

  /** core 에 판매주문이 생긴 주문의 줄을 지운다 — 그 뒤로는 core 가 스스로 뺀다. 조회 실패는 던진다. */
  async settleKnown(channel: SalesChannel): Promise<void> {
    const externalOrderIds = [...(await this.repository.unsettledLines(channel)).keys()];
    if (externalOrderIds.length === 0) return;
    const found = await this.coreOrders.lookup(
      channel,
      externalOrderIds.map((externalOrderId) => ({ externalOrderId })),
    );
    await this.repository.deleteUnsettled(
      channel,
      externalOrderIds.filter((externalOrderId) => found.get(externalOrderId)?.salesOrder),
    );
  }
}

/** 결제완료를 지난(상품준비중·출고) 줄에 살아 있는 수량이 있다 — 취소로 끝난 것이 아니라 채널에서 처리된 것이다. */
function wasHandledInChannel({ lines }: MarketOrder): boolean {
  return lines.some((line) => line.onlyIfCollected && line.unsettledQuantity > 0);
}

/** 상품마다 한 줄로 합친 «뺄 수량». 0 인 줄은 빠진다. */
function unsettledLinesOf(order: MarketOrder, isCollected: boolean): UnsettledLine[] {
  const quantityByItem = new Map<string, number>();
  for (const { channelItemId, unsettledQuantity, onlyIfCollected } of order.lines) {
    if (unsettledQuantity <= 0 || (onlyIfCollected && !isCollected)) continue;
    quantityByItem.set(channelItemId, (quantityByItem.get(channelItemId) ?? 0) + unsettledQuantity);
  }
  return [...quantityByItem].map(([channelItemId, quantity]) => ({ channelItemId, quantity }));
}

function changedItemIdsOf(before: readonly UnsettledLine[], after: readonly UnsettledLine[]): string[] {
  const quantityOf = (lines: readonly UnsettledLine[]) =>
    new Map(lines.map((line) => [line.channelItemId, line.quantity]));
  const [old, next] = [quantityOf(before), quantityOf(after)];
  return [...new Set([...old.keys(), ...next.keys()])].filter((id) => old.get(id) !== next.get(id));
}

function parentsOf(orders: readonly MarketOrder[]): Map<string, string> {
  const parents = new Map<string, string>();
  for (const line of orders.flatMap((order) => order.lines)) {
    if (line.parentProductId) parents.set(line.channelItemId, line.parentProductId);
  }
  return parents;
}
