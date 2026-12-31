import { Injectable } from '@nestjs/common';
import type { SalesChannel } from '@packages/event-contracts/streams';
import { CoreSalesOrderLookupClient } from '../clients/core-sales-order-lookup.client';
import type { MarketOrder } from '../order-collection/channel-order-source.interface';
import { PollingChangeHashService } from '../polling-change-hash.service';
import { MarketStockRepository, type UnsettledLine } from './market-stock.repository';

/** 수집하지 않은 주문에서 이미 끝난 줄을 봤다는 기록(`polling_change_hashes`) — 같은 주문을 여러 주기 다시 읽는다. */
const ENDED_LINES_SEEN = 'market_order_ended_lines';

/**
 * 마켓은 팔았는데 core 는 아직 모르는 수량을 남기고 지운다 (#1246, 설계 §5.2). 마켓에 재고를 보낼 때 이만큼 뺀다.
 * 네이버·쿠팡 주문을 읽는 모든 길(수집 주기, 처리 실패 재시도, 격리 풀기, 즉시 끌어오기)이 부른다.
 */
@Injectable()
export class MarketOrderTracker {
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
    const rewrites: { externalOrderId: string; lines: UnsettledLine[] }[] = [];
    const endedLines: { externalOrderId: string; hash: string }[] = [];
    for (const order of orders) {
      const { externalOrderId } = order;
      const isCollected = collected.has(externalOrderId);
      const before = recorded.get(externalOrderId) ?? [];
      if (isCollected && before.length === 0) continue;

      const lines = unsettledLinesOf(order, isCollected);
      const changedItemIds = changedItemIdsOf(before, lines);
      if (changedItemIds.length > 0) rewrites.push({ externalOrderId, lines });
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
    for (const { externalOrderId, lines } of rewrites) {
      await this.repository.replaceUnsettled(channel, externalOrderId, lines);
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
