import { and, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';

export type HoldKind = 'excluded' | 'on_hold';

export interface HoldDisplay {
  excluded: { reason: string | null; at: string | null } | null;
  shipHold: { reason: string | null; at: string | null; until: string } | null;
}

/** 상자 목록에 싣는 현재 두 상태. 한 번의 DB 조회로 여러 상자를 읽는다. */
export async function loadHoldDetails(trx: DbTx, shipmentIds: readonly string[]): Promise<Map<string, HoldDisplay>> {
  if (shipmentIds.length === 0) return new Map();
  const item = wmsTables.fulfillmentOrderItems;
  const order = wmsTables.fulfillmentOrders;
  const rows = await trx
    .select({
      shipmentId: wmsTables.shipmentLines.shipmentId,
      previousTier: item.allocationExcludePreviousTier,
      excludedReason: item.allocationExcludeReason,
      excludedAt: item.allocationExcludedAt,
      holdUntil: order.shipHoldUntil,
      holdReason: order.shipHoldReason,
      holdAt: order.shipHoldSetAt,
      activeHold: sql<boolean>`${order.shipHoldUntil} > now()`,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(item, eq(item.id, wmsTables.shipmentLines.fulfillmentOrderItemId))
    .innerJoin(order, eq(order.id, item.fulfillmentOrderId))
    .where(
      and(
        inArray(wmsTables.shipmentLines.shipmentId, [...shipmentIds]),
        or(isNotNull(item.allocationExcludePreviousTier), gt(order.shipHoldUntil, sql`now()`)),
      ),
    );

  const details = new Map<string, HoldDisplay>();
  for (const row of rows) {
    const current = details.get(row.shipmentId) ?? { excluded: null, shipHold: null };
    if (row.previousTier !== null) {
      const at = row.excludedAt?.toISOString() ?? null;
      if (!current.excluded || (at !== null && (current.excluded.at ?? '') < at)) {
        current.excluded = { reason: row.excludedReason, at };
      }
    }
    if (row.activeHold && row.holdUntil !== null) {
      const until = row.holdUntil.toISOString();
      if (!current.shipHold || current.shipHold.until < until) {
        current.shipHold = { reason: row.holdReason, at: row.holdAt?.toISOString() ?? null, until };
      }
    }
    details.set(row.shipmentId, current);
  }
  return details;
}

/** 배정 제외가 날짜 보류보다 앞선다. 기존 수동 `hold` 등급만으로는 출고를 막지 않는다. */
export async function loadHeldShipmentIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Map<string, HoldKind>> {
  if (shipmentIds.length === 0) return new Map();

  const item = wmsTables.fulfillmentOrderItems;
  const order = wmsTables.fulfillmentOrders;
  const rows = await trx
    .selectDistinct({
      shipmentId: wmsTables.shipmentLines.shipmentId,
      excluded: sql<boolean>`${item.allocationExcludePreviousTier} IS NOT NULL`,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(item, eq(item.id, wmsTables.shipmentLines.fulfillmentOrderItemId))
    .innerJoin(order, eq(order.id, item.fulfillmentOrderId))
    .where(
      and(
        inArray(wmsTables.shipmentLines.shipmentId, [...shipmentIds]),
        or(isNotNull(item.allocationExcludePreviousTier), gt(order.shipHoldUntil, sql`now()`)),
      ),
    );

  const held = new Map<string, HoldKind>();
  for (const row of rows) {
    if (row.excluded || !held.has(row.shipmentId)) held.set(row.shipmentId, row.excluded ? 'excluded' : 'on_hold');
  }
  return held;
}
