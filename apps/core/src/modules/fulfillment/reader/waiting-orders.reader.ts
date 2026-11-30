import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { receivesStock } from '../stock-allocation/allocate';
import { allocationOrderSql } from '../stock-allocation/allocation-order.sql';
import { loadSellmateShipmentIds } from '../services/sellmate-handed-over-shipments';
import { loadSkuStockBudgets } from './sku-stock-budget';
import { DemandLine, StockBudget, waitingTotal } from './waiting-orders.calc';

export interface WaitingOrders {
  skuId: string;
  orders: number;
  qty: number;
}

/**
 * 상품별 «기다리는 주문» — 아직 작업을 시작하지 않은 상자 중 지금 집을 수 있는 재고로 나가지 못하는 몫.
 * 집을 수 있는 재고는 배치 시작의 배정과 같다(ON_HAND − 적치 전 입고 − 배치가 쥔 몫). 그래서 입고 뒤 예약이
 * 잡혀도 적치하기 전까지는 그대로 세고, 적치하면 줄어든다.
 */
@Injectable()
export class WaitingOrdersReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  /** 기다리는 주문이 있는 상품만 돌려준다 */
  async forSkus(warehouseId: string, requestedSkuIds: readonly string[], tx?: DbTx): Promise<WaitingOrders[]> {
    const skuIds = [...new Set(requestedSkuIds)];
    if (skuIds.length === 0) return [];
    return this.dbService.run(async (trx) => {
      const demand = await this.demandLines(trx, warehouseId, skuIds);
      if (demand.length === 0) return [];

      const reserved = await this.confirmedReservations(trx, warehouseId, skuIds);
      const started = await this.startedQuantities(
        trx,
        demand.map((row) => row.lineId),
      );
      const notOurs = await loadSellmateShipmentIds(trx, [...new Set(demand.map((row) => row.shipmentId))]);
      // 확정 예약은 아직 빼지 않은 값이다 — 아래에서 뺀다
      const stock = new Map<string, StockBudget>();
      for (const [skuId, budget] of await loadSkuStockBudgets(trx, warehouseId, skuIds)) {
        stock.set(skuId, { pickableQty: budget.pickableQty, unreservedQty: budget.onHandQty });
      }

      const reservedByLine = new Map(reserved.map((row) => [row.shipmentLineId, Number(row.qty)]));
      for (const row of reserved) {
        const budget = stock.get(row.skuId);
        if (budget) budget.unreservedQty -= Number(row.qty);
      }

      const bySku = new Map<string, DemandLine[]>();
      for (const row of demand) {
        const lines = bySku.get(row.skuId) ?? [];
        lines.push({
          orderKey: row.salesOrderId ?? row.fulfillmentOrderId,
          qty: row.qty,
          reservedQty: reservedByLine.get(row.lineId) ?? 0,
          startedQty: started.get(row.lineId) ?? 0,
          counted: !notOurs.has(row.shipmentId),
          receives: receivesStock({ tier: row.allocationTier, handedOver: notOurs.has(row.shipmentId) }),
        });
        bySku.set(row.skuId, lines);
      }

      return skuIds.flatMap((skuId) => {
        const total = waitingTotal(bySku.get(skuId) ?? [], stock.get(skuId) ?? { pickableQty: 0, unreservedQty: 0 });
        return total.qty > 0 ? [{ skuId, ...total }] : [];
      });
    }, tx);
  }

  /** 나갈 상자의 줄을 재고를 받는 순서대로(배정 함수와 같은 순서) */
  private demandLines(trx: DbTx, warehouseId: string, skuIds: string[]) {
    return trx
      .select({
        lineId: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        fulfillmentOrderId: wmsTables.fulfillmentOrders.id,
        salesOrderId: wmsTables.fulfillmentOrders.salesOrderId,
        allocationTier: wmsTables.fulfillmentOrderItems.allocationTier,
      })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(
        and(
          eq(wmsTables.shipments.warehouseId, warehouseId),
          isNull(wmsTables.shipments.supplierId),
          inArray(wmsTables.shipments.status, ['draft', 'planned']),
          inArray(wmsTables.shipmentLines.skuId, skuIds),
        ),
      )
      .orderBy(
        allocationOrderSql({
          line: sql`shipment_lines`,
          item: sql`fulfillment_order_items`,
          fo: sql`fulfillment_orders`,
        }),
      );
  }

  private confirmedReservations(trx: DbTx, warehouseId: string, skuIds: string[]) {
    return trx
      .select({
        skuId: wmsTables.stockReservations.skuId,
        shipmentLineId: wmsTables.stockReservations.shipmentLineId,
        qty: sql<number>`sum(${wmsTables.stockReservations.quantity})::int`,
      })
      .from(wmsTables.stockReservations)
      .where(
        and(
          inArray(wmsTables.stockReservations.skuId, skuIds),
          eq(wmsTables.stockReservations.warehouseId, warehouseId),
          eq(wmsTables.stockReservations.targetType, 'SHIPMENT_LINE'),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      )
      .groupBy(wmsTables.stockReservations.skuId, wmsTables.stockReservations.shipmentLineId);
  }

  /** 시작한 배치가 줄에 배정한 수량 — 그만큼은 배치가 쥔 재고에 들어 있다 */
  private async startedQuantities(trx: DbTx, lineIds: string[]): Promise<Map<string, number>> {
    const rows = await trx
      .select({
        lineId: wmsTables.pickingSourceAllocations.shipmentLineId,
        qty: sql<number>`sum(${wmsTables.pickingSourceAllocations.qty})::int`,
      })
      .from(wmsTables.pickingSourceAllocations)
      .innerJoin(
        wmsTables.outboundBatchWorkItems,
        eq(wmsTables.outboundBatchWorkItems.id, wmsTables.pickingSourceAllocations.workItemId),
      )
      .where(
        and(
          inArray(wmsTables.pickingSourceAllocations.shipmentLineId, lineIds),
          notInArray(wmsTables.outboundBatchWorkItems.status, ['completed', 'excluded']),
        ),
      )
      .groupBy(wmsTables.pickingSourceAllocations.shipmentLineId);
    return new Map(rows.map((row) => [row.lineId, Number(row.qty)]));
  }
}
