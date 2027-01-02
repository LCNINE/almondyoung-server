import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  not,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { type DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { WAYBILL_TERMINAL_STATUSES } from '../../fulfillment/waybill/waybill.constants';
import { ACTIVE_SHIPMENT_STATUSES } from '../../fulfillment/fulfillment-order/fulfillment-order-projection';
import { lineDemandSql, lineSkuQuantitiesSql } from '../line-quantities/line-quantities.sql';
import { printLineSql } from '../../product-matching/line-composition/line-resolved.sql';

/** CS 전용 읽기 조건. 주문내역·내보내기는 두 플래그를 보내지 않으므로 기존 쿼리에 이 계산을 붙이지 않는다. */
export function csOrderSearchConditions(
  trx: DbTx,
  options: { unshippedOnly?: boolean; missingWaybillOnly?: boolean },
): SQL[] {
  if (!options.unshippedOnly && !options.missingWaybillOnly) return [];

  const S = wmsTables;
  const currentOrder = sql`select ${S.salesOrders.id}`;
  const activeOrder = notInArray(S.salesOrders.status, ['cancelled', 'timeout']);
  const liveUpload = exists(
    trx
      .select({ x: sql`1` })
      .from(S.sellmateWaybills)
      .where(and(eq(S.sellmateWaybills.salesOrderId, S.salesOrders.id), isNull(S.sellmateWaybills.voidedAt))),
  );
  const physicalDemand = exists(
    trx
      .select({ x: sql`1` })
      .from(S.salesOrderLines)
      .where(
        and(
          eq(S.salesOrderLines.salesOrderId, S.salesOrders.id),
          sql`${S.salesOrderLines.requiresShipping} IS DISTINCT FROM false`,
          sql`${S.salesOrderLines.fulfillmentKind} IS DISTINCT FROM 'digital'`,
          sql`NOT ${printLineSql()}`,
          sql`${lineDemandSql(S.salesOrderLines.quantity, S.salesOrderLines.id)} > 0`,
        ),
      ),
  );
  const unboxedDemand = exists(
    trx
      .select({ x: sql`1` })
      .from(S.salesOrderLines)
      .where(
        and(
          eq(S.salesOrderLines.salesOrderId, S.salesOrders.id),
          sql`${S.salesOrderLines.requiresShipping} IS DISTINCT FROM false`,
          sql`${S.salesOrderLines.fulfillmentKind} IS DISTINCT FROM 'digital'`,
          sql`NOT ${printLineSql()}`,
          sql`${lineDemandSql(S.salesOrderLines.quantity, S.salesOrderLines.id)} > 0`,
          notExists(
            trx
              .select({ x: sql`1` })
              .from(S.fulfillmentOrderItems)
              .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
              .where(
                and(
                  eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
                  sql`${S.fulfillmentOrderItems.salesOrderLineId} = ${S.salesOrderLines.id}::text`,
                ),
              ),
          ),
        ),
      ),
  );
  const activePrint = exists(
    trx
      .select({ x: sql`1` })
      .from(S.printOrders)
      .where(
        and(
          eq(S.printOrders.salesOrderId, S.salesOrders.id),
          sql`${S.printOrders.status} <> 'cancelled'`,
          or(isNotNull(S.printOrders.almondDesignId), isNotNull(S.printOrders.printFileId)),
        ),
      ),
  );

  const conditions: SQL[] = [];

  if (options.unshippedOnly) {
    const skuOutstanding = sql`exists (
      select 1 from (${lineSkuQuantitiesSql(currentOrder)}) as cs_sku
      where cs_sku.outstanding > 0
    )`;
    const printOutstanding = exists(
      trx
        .select({ x: sql`1` })
        .from(S.printOrders)
        .where(
          and(
            eq(S.printOrders.salesOrderId, S.salesOrders.id),
            notInArray(S.printOrders.status, ['cancelled', 'shipped', 'delivered']),
            or(isNotNull(S.printOrders.almondDesignId), isNotNull(S.printOrders.printFileId)),
          ),
        ),
    );

    conditions.push(
      and(
        activeOrder,
        notInArray(S.salesOrders.status, ['shipped', 'delivered']),
        not(liveUpload),
        or(skuOutstanding, unboxedDemand, printOutstanding),
      )!,
    );
  }

  if (options.missingWaybillOnly) {
    const liveWaybill = trx
      .select({ x: sql`1` })
      .from(S.waybills)
      .where(
        and(
          eq(S.waybills.shipmentId, S.shipments.id),
          notInArray(S.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
          isNotNull(S.waybills.trackingNo),
        ),
      );
    const boxWithoutWaybill = exists(
      trx
        .select({ x: sql`1` })
        .from(S.shipments)
        .innerJoin(S.shipmentLines, eq(S.shipmentLines.shipmentId, S.shipments.id))
        .innerJoin(S.fulfillmentOrderItems, eq(S.fulfillmentOrderItems.id, S.shipmentLines.fulfillmentOrderItemId))
        .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
        .where(
          and(
            eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
            inArray(S.shipments.status, [...ACTIVE_SHIPMENT_STATUSES]),
            notExists(liveWaybill),
          ),
        ),
    );
    const printWithoutWaybill = exists(
      trx
        .select({ x: sql`1` })
        .from(S.printOrders)
        .where(
          and(
            eq(S.printOrders.salesOrderId, S.salesOrders.id),
            sql`${S.printOrders.status} <> 'cancelled'`,
            or(isNotNull(S.printOrders.almondDesignId), isNotNull(S.printOrders.printFileId)),
            isNull(S.printOrders.trackingNumber),
          ),
        ),
    );
    const anyLiveWaybill = exists(
      trx
        .select({ x: sql`1` })
        .from(S.shipments)
        .innerJoin(S.shipmentLines, eq(S.shipmentLines.shipmentId, S.shipments.id))
        .innerJoin(S.fulfillmentOrderItems, eq(S.fulfillmentOrderItems.id, S.shipmentLines.fulfillmentOrderItemId))
        .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
        .where(
          and(
            eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
            notInArray(S.shipments.status, ['canceled', 'superseded']),
            exists(liveWaybill),
          ),
        ),
    );
    const anyRelevantBox = exists(
      trx
        .select({ x: sql`1` })
        .from(S.shipments)
        .innerJoin(S.shipmentLines, eq(S.shipmentLines.shipmentId, S.shipments.id))
        .innerJoin(S.fulfillmentOrderItems, eq(S.fulfillmentOrderItems.id, S.shipmentLines.fulfillmentOrderItemId))
        .innerJoin(S.fulfillmentOrders, eq(S.fulfillmentOrders.id, S.fulfillmentOrderItems.fulfillmentOrderId))
        .where(
          and(
            eq(S.fulfillmentOrders.salesOrderId, S.salesOrders.id),
            notInArray(S.shipments.status, ['canceled', 'superseded']),
          ),
        ),
    );
    const trackedPrint = exists(
      trx
        .select({ x: sql`1` })
        .from(S.printOrders)
        .where(
          and(
            eq(S.printOrders.salesOrderId, S.salesOrders.id),
            sql`${S.printOrders.status} <> 'cancelled'`,
            isNotNull(S.printOrders.trackingNumber),
          ),
        ),
    );

    conditions.push(
      and(
        activeOrder,
        not(liveUpload),
        or(physicalDemand, activePrint),
        or(
          boxWithoutWaybill,
          printWithoutWaybill,
          and(
            not(anyLiveWaybill),
            not(trackedPrint),
            or(not(anyRelevantBox), inArray(S.salesOrders.status, ['shipped', 'delivered'])),
          ),
        ),
      )!,
    );
  }

  return conditions;
}
