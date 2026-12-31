import { Injectable } from '@nestjs/common';
import type { SalesChannel } from '@packages/event-contracts/streams';
import { CoreSalesOrderLookupClient } from '../clients/core-sales-order-lookup.client';
import type { MarketOrder } from '../order-collection/channel-order-source.interface';
import { MarketStockRepository, type UnsettledLine } from './market-stock.repository';

/**
 * 마켓은 팔았는데 core 는 아직 모르는 수량을 남기고 지운다 (#1246, 설계 §5.2). 마켓에 재고를 보낼 때 이만큼 뺀다.
 * 네이버·쿠팡 수집 주기만 부른다.
 */
@Injectable()
export class MarketOrderTracker {
  constructor(
    private readonly repository: MarketStockRepository,
    private readonly coreOrders: CoreSalesOrderLookupClient,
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

    const changes = orders.flatMap((order) => {
      const isCollected = collected.has(order.externalOrderId);
      const before = recorded.get(order.externalOrderId) ?? [];
      const after = unsettledLinesOf(order, isCollected);
      if (isCollected && before.length === 0) return [];
      const changedItemIds = changedItemIdsOf(before, after);
      return changedItemIds.length > 0 ? [{ externalOrderId: order.externalOrderId, after, changedItemIds }] : [];
    });
    if (changes.length === 0) return;

    // 표시가 먼저다 — 줄을 먼저 쓰면 표시가 실패했을 때 다음 주기는 바뀐 것이 없다고 본다.
    await this.repository.requestResend(
      channel,
      changes.flatMap((change) => change.changedItemIds),
      new Date(),
    );
    for (const { externalOrderId, after } of changes) {
      await this.repository.replaceUnsettled(channel, externalOrderId, after);
    }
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
