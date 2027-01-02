import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { recallableDispatchAttempts } from '../../fulfillment/shipment/recallable-dispatch-attempts';
import { combinedTierOf } from '../../fulfillment/allocation-tier/combined-tier';
import { WAYBILL_TERMINAL_STATUSES } from '../../fulfillment/waybill/waybill.constants';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { selectCompositionItemViews } from '../../product-matching/line-composition/line-composition-views';
import { lineCanceledQuantitySql } from '../line-quantities/line-quantities.sql';
import { buildTrackingUrl } from '../services/store-sales-orders.service';
import { selectOrderCsRecords } from './order-cs-records';
import { OrderWorkViewBoxDto, OrderWorkViewOrderDto } from './order-work-view.dto';

const SO = wmsTables.salesOrders;
const L = wmsTables.salesOrderLines;
const M = wmsTables.productMatchings;
const FO = wmsTables.fulfillmentOrders;
const FOI = wmsTables.fulfillmentOrderItems;
const S = wmsTables.shipments;
const SL = wmsTables.shipmentLines;
const W = wmsTables.waybills;

const CLOSED_WORK_ITEM_STATUSES = ['completed', 'excluded'] as const;

type BoxFacts = Omit<OrderWorkViewBoxDto, 'lines'>;

@Injectable()
export class OrderWorkViewReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async forOrders(salesOrderIds: string[], tx?: DbTx): Promise<OrderWorkViewOrderDto[]> {
    const ids = [...new Set(salesOrderIds)];

    if (ids.length === 0) {
      return [];
    }

    return this.dbService.run(async (trx) => {
      const [orders, lines, tierRows, boxLines, csRecords, uploadedWaybills] = await Promise.all([
        this.orders(trx, ids),
        this.lines(trx, ids),
        this.liveTiers(trx, ids),
        this.boxLines(trx, ids),
        selectOrderCsRecords(trx, ids),
        this.uploadedWaybills(trx, ids),
      ]);
      const [linksByMatching, compositionByLine, boxes] = await Promise.all([
        this.links(
          trx,
          lines.flatMap((line) => (line.matchingId ? [line.matchingId] : [])),
        ),
        selectCompositionItemViews(
          trx,
          lines.filter((line) => line.compositionSource !== null).map((line) => line.id),
        ),
        this.boxes(trx, [...new Set(boxLines.map((line) => line.shipmentId))]),
      ]);

      const linesByOrder = groupBy(lines, (line) => line.salesOrderId);
      const csByOrder = groupBy(csRecords, (record) => record.salesOrderId);
      const tiersByLine = groupBy(tierRows, (row) => row.salesOrderLineId);
      const boxLinesByOrder = groupBy(boxLines, (line) => line.salesOrderId);
      const uploadedByOrder = groupBy(uploadedWaybills, (waybill) => waybill.salesOrderId);
      const matchedSkusOf = (matchingId: string | null) => (matchingId ? (linksByMatching.get(matchingId) ?? []) : []);
      const itemsOf = (line: (typeof lines)[number]) =>
        line.compositionSource !== null
          ? (compositionByLine.get(line.id) ?? [])
          : matchedSkusOf(line.matchingId).map(({ quantity, ...sku }) => ({ ...sku, qtyPerUnit: quantity }));

      const stockOf = await this.stock(
        trx,
        lines.flatMap((line) => itemsOf(line).map((item) => item.skuId)),
        orders.flatMap((order) => (order.warehouseId ? [order.warehouseId] : [])),
      );
      const orderById = new Map(orders.map((order) => [order.salesOrderId, order]));

      return ids.flatMap((id) => {
        const order = orderById.get(id);

        if (!order) {
          return [];
        }

        const { warehouseId } = order;
        const linesByBox = groupBy(boxLinesByOrder.get(id) ?? [], (line) => line.shipmentId);

        return [
          {
            ...order,
            lines: (linesByOrder.get(id) ?? []).map((line) => ({
              salesOrderLineId: line.id,
              canceledQty: line.canceledQty,
              matchingId: line.matchingId,
              matchingStatus: line.matchingStatus,
              matchingStrategy: line.matchingStrategy,
              matchedSkus: matchedSkusOf(line.matchingId),
              compositionSource: line.compositionSource,
              composition: compositionByLine.get(line.id) ?? [],
              items: itemsOf(line).map((item) => ({
                ...item,
                stockQty: warehouseId ? stockOf(item.skuId, warehouseId) : null,
              })),
              allocationTier: combinedTierOf((tiersByLine.get(line.id) ?? []).map((row) => row.tier)),
            })),
            boxes: [...linesByBox].flatMap(([shipmentId, shipmentLines]) => {
              const box = boxes.get(shipmentId);

              if (!box) {
                return [];
              }

              return [
                {
                  ...box,
                  lines: shipmentLines.map((line) => ({
                    shipmentLineId: line.shipmentLineId,
                    lineVersion: line.lineVersion,
                    salesOrderLineId: line.salesOrderLineId,
                    skuId: line.skuId,
                    qty: line.qty,
                    reservedQty: line.reservedQty,
                    allocationTier: line.allocationTier,
                  })),
                },
              ];
            }),
            csRecords: (csByOrder.get(id) ?? []).map((record) => ({
              key: record.key,
              type: record.type,
              done: record.done,
              salesOrderLineId: record.salesOrderLineId,
              shipmentIds: record.shipmentIds,
              at: record.at,
              actorId: record.actorId,
              note: record.note ?? null,
            })),
            uploadedWaybills: (uploadedByOrder.get(id) ?? []).map(({ id: waybillId, carrier, trackingNo }) => ({
              id: waybillId,
              carrier,
              trackingNo,
              trackingUrl: buildTrackingUrl(carrier, trackingNo),
            })),
          },
        ];
      });
    }, tx);
  }

  private orders(tx: DbTx, ids: string[]) {
    return tx
      .select({
        salesOrderId: SO.id,
        manualVendorName: wmsTables.manualOrderVendors.name,
        fulfillmentOrderId: FO.id,
        warehouseId: FO.warehouseId,
        warehouseName: wmsTables.warehouses.name,
      })
      .from(SO)
      .leftJoin(wmsTables.manualOrderVendors, eq(wmsTables.manualOrderVendors.id, SO.manualVendorId))
      .leftJoin(FO, eq(FO.salesOrderId, SO.id))
      .leftJoin(wmsTables.warehouses, eq(wmsTables.warehouses.id, FO.warehouseId))
      .where(inArray(SO.id, ids));
  }

  private lines(tx: DbTx, ids: string[]) {
    return tx
      .select({
        id: L.id,
        salesOrderId: L.salesOrderId,
        compositionSource: L.compositionSource,
        matchingId: M.id,
        matchingStatus: M.status,
        matchingStrategy: M.strategy,
        canceledQty: lineCanceledQuantitySql(L.id, 'any'),
      })
      .from(L)
      .leftJoin(M, eq(M.variantId, L.variantId))
      .where(inArray(L.salesOrderId, ids))
      .orderBy(asc(L.createdAt), asc(L.id));
  }

  private uploadedWaybills(tx: DbTx, ids: string[]) {
    const U = wmsTables.sellmateWaybills;

    return tx
      .select({ id: U.id, salesOrderId: U.salesOrderId, carrier: U.carrier, trackingNo: U.trackingNo })
      .from(U)
      // 무효가 된 번호는 현재 송장이 아니다 — 정정 이력은 주문의 업로드 송장 조회가 따로 낸다
      .where(and(inArray(U.salesOrderId, ids), isNull(U.voidedAt)))
      .orderBy(asc(U.createdAt));
  }

  private liveTiers(tx: DbTx, ids: string[]) {
    return tx
      .selectDistinct({ salesOrderLineId: FOI.salesOrderLineId, tier: FOI.allocationTier })
      .from(FOI)
      .innerJoin(FO, eq(FO.id, FOI.fulfillmentOrderId))
      .where(
        and(inArray(FO.salesOrderId, ids), isNotNull(FOI.salesOrderLineId), sql`${FOI.qty} - ${FOI.canceledQty} > 0`),
      );
  }

  private boxLines(tx: DbTx, ids: string[]) {
    return tx
      .select({
        salesOrderId: SO.id,
        shipmentId: S.id,
        shipmentLineId: SL.id,
        lineVersion: SL.lineVersion,
        salesOrderLineId: FOI.salesOrderLineId,
        skuId: SL.skuId,
        qty: SL.qty,
        reservedQty: SL.reservedQty,
        allocationTier: FOI.allocationTier,
      })
      .from(SL)
      .innerJoin(S, eq(S.id, SL.shipmentId))
      .innerJoin(FOI, eq(FOI.id, SL.fulfillmentOrderItemId))
      .innerJoin(FO, eq(FO.id, FOI.fulfillmentOrderId))
      .innerJoin(SO, eq(SO.id, FO.salesOrderId))
      .where(and(inArray(SO.id, ids), notInArray(S.status, ['canceled', 'superseded'])))
      .orderBy(asc(S.createdAt), asc(S.id), asc(SL.createdAt), asc(SL.id));
  }

  private async links(tx: DbTx, matchingIds: string[]) {
    const K = wmsTables.productVariantSkuLinks;
    const rows =
      matchingIds.length === 0
        ? []
        : await tx
            .select({
              matchingId: K.productMatchingId,
              skuId: K.skuId,
              skuCode: wmsTables.skus.code,
              skuName: wmsTables.skus.name,
              quantity: K.quantity,
            })
            .from(K)
            .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, K.skuId))
            .where(inArray(K.productMatchingId, [...new Set(matchingIds)]))
            .orderBy(asc(wmsTables.skus.code));

    return new Map(
      [...groupBy(rows, (row) => row.matchingId)].map(([matchingId, group]) => [
        matchingId,
        group.map(({ skuId, skuCode, skuName, quantity }) => ({ skuId, skuCode, skuName, quantity })),
      ]),
    );
  }

  private async boxes(tx: DbTx, shipmentIds: string[]): Promise<Map<string, BoxFacts>> {
    if (shipmentIds.length === 0) {
      return new Map();
    }

    const I = wmsTables.outboundBatchWorkItems;
    const [shipments, waybills, workItems, attempts] = await Promise.all([
      tx
        .select({
          shipmentId: S.id,
          status: S.status,
          shippedAt: S.shippedAt,
          supplierId: S.supplierId,
          supplierName: sql<string | null>`max(${wmsTables.suppliers.name})`,
          shipHoldUntil: sql<Date | string | null>`max(${FO.shipHoldUntil}) FILTER (WHERE ${FO.shipHoldUntil} > now())`,
          manifestVersion: S.manifestVersion,
          totalQty: sql<number>`sum(${SL.qty})::int`,
          orderIds: sql<string[]>`array_agg(distinct ${FO.salesOrderId})`,
        })
        .from(S)
        .innerJoin(SL, eq(SL.shipmentId, S.id))
        .innerJoin(FOI, eq(FOI.id, SL.fulfillmentOrderItemId))
        .innerJoin(FO, eq(FO.id, FOI.fulfillmentOrderId))
        .leftJoin(wmsTables.suppliers, eq(wmsTables.suppliers.id, S.supplierId))
        .where(inArray(S.id, shipmentIds))
        .groupBy(S.id),
      tx
        .select({ shipmentId: W.shipmentId, id: W.id, trackingNo: W.trackingNo, carrier: W.carrier, status: W.status })
        .from(W)
        .where(and(inArray(W.shipmentId, shipmentIds), notInArray(W.status, [...WAYBILL_TERMINAL_STATUSES]))),
      tx
        .select({ shipmentId: I.shipmentId })
        .from(I)
        .where(and(inArray(I.shipmentId, shipmentIds), notInArray(I.status, [...CLOSED_WORK_ITEM_STATUSES]))),
      recallableDispatchAttempts(tx, shipmentIds),
    ]);
    const waybillByBox = new Map(waybills.map(({ shipmentId, ...waybill }) => [shipmentId, waybill]));
    const inBatch = new Set(workItems.map((item) => item.shipmentId));

    return new Map(
      shipments.map((box) => [
        box.shipmentId,
        {
          shipmentId: box.shipmentId,
          status: box.status,
          shippedAt: box.shippedAt?.toISOString() ?? null,
          supplierBox: box.supplierId !== null,
          supplierName: box.supplierName,
          shipHoldUntil: box.shipHoldUntil === null ? null : new Date(box.shipHoldUntil).toISOString(),
          manifestVersion: box.manifestVersion,
          otherOrders: box.orderIds.length > 1,
          orderIds: box.orderIds,
          totalQty: box.totalQty,
          inBatch: inBatch.has(box.shipmentId),
          waybill: waybillByBox.get(box.shipmentId) ?? null,
          dispatchAttemptId: attempts.get(box.shipmentId) ?? null,
        },
      ]),
    );
  }

  private async stock(tx: DbTx, skuIds: string[], warehouseIds: string[]) {
    const G = wmsTables.stockLedgers;
    const rows =
      skuIds.length === 0 || warehouseIds.length === 0
        ? []
        : await tx
            .select({ skuId: G.skuId, warehouseId: G.warehouseId, qty: sql<number>`sum(${G.qty})::int` })
            .from(G)
            .where(
              and(
                inArray(G.skuId, [...new Set(skuIds)]),
                inArray(G.warehouseId, [...new Set(warehouseIds)]),
                eq(G.stockState, 'ON_HAND'),
              ),
            )
            .groupBy(G.skuId, G.warehouseId);
    const qtyByKey = new Map(rows.map((row) => [`${row.skuId}:${row.warehouseId}`, row.qty]));

    return (skuId: string, warehouseId: string): number => qtyByKey.get(`${skuId}:${warehouseId}`) ?? 0;
  }
}

function groupBy<T, K>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();

  for (const row of rows) {
    const group = groups.get(keyOf(row)) ?? [];

    group.push(row);
    groups.set(keyOf(row), group);
  }

  return groups;
}
