import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import type { AllocationTier } from '../stock-allocation/allocate';

export interface StockHoldCurrentItem {
  id: string;
  fulfillmentOrderId: string;
  tier: AllocationTier;
  excluded: boolean;
  excludedPreviousTier: AllocationTier | null;
  excludedReason: string | null;
  excludedAt: string | null;
}

export interface StockHoldCurrentOrder {
  id: string;
  holdUntil: string | null;
  holdReason: string | null;
  holdSetAt: string | null;
}

/** 현재 배정 모델의 사실만 읽는다. `hold` 등급을 #1542 배정 제외로 해석하지 않는다. */
export interface StockHoldCurrentFacts {
  shipmentId: string;
  status: (typeof wmsTables.shipments.$inferSelect)['status'];
  items: StockHoldCurrentItem[];
  orders: StockHoldCurrentOrder[];
}

/** 기존 수동 `hold` 등급과 #1542 배정 제외를 구별한다. */
export function isAllocationExcluded(previousTier: AllocationTier | null): boolean {
  return previousTier !== null;
}

@Injectable()
export class StockHoldCurrentReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  load(shipmentId: string, tx?: DbTx): Promise<StockHoldCurrentFacts> {
    return this.dbService.run(async (trx) => {
      const [shipment] = await trx
        .select({ id: wmsTables.shipments.id, status: wmsTables.shipments.status })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, shipmentId))
        .limit(1);
      if (!shipment) throw new NotFoundError(`Shipment not found: ${shipmentId}`);

      const rows = await trx
        .selectDistinct({
          id: wmsTables.fulfillmentOrderItems.id,
          fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
          tier: wmsTables.fulfillmentOrderItems.allocationTier,
          excludedPreviousTier: wmsTables.fulfillmentOrderItems.allocationExcludePreviousTier,
          excludedReason: wmsTables.fulfillmentOrderItems.allocationExcludeReason,
          excludedAt: wmsTables.fulfillmentOrderItems.allocationExcludedAt,
        })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
        .orderBy(wmsTables.fulfillmentOrderItems.id);

      const orderIds = [...new Set(rows.map((row) => row.fulfillmentOrderId))];
      const orders = orderIds.length
        ? await trx
            .select({
              id: wmsTables.fulfillmentOrders.id,
              activeUntil: sql<Date | null>`CASE WHEN ${wmsTables.fulfillmentOrders.shipHoldUntil} > now()
                THEN ${wmsTables.fulfillmentOrders.shipHoldUntil} END`,
              holdReason: wmsTables.fulfillmentOrders.shipHoldReason,
              holdSetAt: wmsTables.fulfillmentOrders.shipHoldSetAt,
            })
            .from(wmsTables.fulfillmentOrders)
            .where(inArray(wmsTables.fulfillmentOrders.id, orderIds))
            .orderBy(wmsTables.fulfillmentOrders.id)
        : [];

      return {
        shipmentId,
        status: shipment.status,
        items: rows.map((row) => ({
          id: row.id,
          fulfillmentOrderId: row.fulfillmentOrderId,
          tier: row.tier,
          excluded: isAllocationExcluded(row.excludedPreviousTier),
          excludedPreviousTier: row.excludedPreviousTier,
          excludedReason: row.excludedPreviousTier ? row.excludedReason : null,
          excludedAt: row.excludedPreviousTier ? (row.excludedAt?.toISOString() ?? null) : null,
        })),
        orders: orders.map((order) => ({
          id: order.id,
          holdUntil: order.activeUntil?.toISOString() ?? null,
          holdReason: order.activeUntil ? order.holdReason : null,
          holdSetAt: order.activeUntil ? (order.holdSetAt?.toISOString() ?? null) : null,
        })),
      };
    }, tx);
  }
}
