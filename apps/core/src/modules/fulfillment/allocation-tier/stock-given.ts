import { and, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';

export interface StockGiven {
  /** 그 순위 변경의 시각 */
  at: Date;
  /** 그 순위 변경에서 재고를 받은 주문(번호, 정렬) */
  orderNos: string[];
}

/**
 * 상자마다 «순위 변경으로 재고를 잃은 마지막 기록» — `allocation_tier_change_effects` 에서 그 상자의 줄 가운데
 * 예약이 준(`to_qty < from_qty`) 것이 있는 가장 최근 변경과, 같은 변경에서 예약이 는 줄의 주문 번호.
 * 주문 번호는 고객이 아는 번호(`display_order_no`, 없으면 채널 주문번호)다 — 판매주문이 없는 출고(교환·위탁)는 번호가 없어 빠진다.
 * 상자 묶음 하나를 쿼리 둘로 읽는다(상자마다 읽지 않는다).
 */
export async function loadStockGiven(trx: DbTx, shipmentIds: readonly string[]): Promise<Map<string, StockGiven>> {
  if (shipmentIds.length === 0) return new Map();
  const effects = wmsTables.allocationTierChangeEffects;
  const changes = wmsTables.allocationTierChanges;

  const losses = await trx
    .select({ shipmentId: effects.shipmentId, changeId: changes.id, at: changes.createdAt })
    .from(effects)
    .innerJoin(changes, eq(changes.id, effects.changeId))
    .where(and(inArray(effects.shipmentId, [...shipmentIds]), lt(effects.toQty, effects.fromQty)))
    .orderBy(desc(changes.createdAt), desc(changes.id));
  const latest = new Map<string, { changeId: string; at: Date }>();
  for (const row of losses) {
    if (!latest.has(row.shipmentId)) latest.set(row.shipmentId, { changeId: row.changeId, at: row.at });
  }
  if (latest.size === 0) return new Map();

  const changeIds = [...new Set([...latest.values()].map((entry) => entry.changeId))];
  const receivers = await trx
    .selectDistinct({
      changeId: effects.changeId,
      orderNo: sql<
        string | null
      >`COALESCE(${wmsTables.salesOrders.displayOrderNo}, ${wmsTables.salesOrders.channelOrderId})`,
    })
    .from(effects)
    .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.id, effects.shipmentLineId))
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .innerJoin(
      wmsTables.fulfillmentOrders,
      eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
    )
    .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
    .where(and(inArray(effects.changeId, changeIds), gt(effects.toQty, effects.fromQty)));
  const orderNosByChange = new Map<string, Set<string>>();
  for (const row of receivers) {
    if (!row.orderNo) continue;
    const orderNos = orderNosByChange.get(row.changeId) ?? new Set<string>();
    orderNos.add(row.orderNo);
    orderNosByChange.set(row.changeId, orderNos);
  }

  return new Map(
    [...latest].map(([shipmentId, { changeId, at }]) => [
      shipmentId,
      { at, orderNos: [...(orderNosByChange.get(changeId) ?? [])].sort() },
    ]),
  );
}
