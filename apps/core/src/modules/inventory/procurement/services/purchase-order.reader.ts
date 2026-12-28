import { Injectable } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { eq, and, or, sql, desc, inArray, SQL } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { PurchaseOrderResponse, PurchaseOrderStatus, PurchaseOrderType } from '../dto/purchase-order.dto';
import {
  PurchaseOrderDiscrepancySummaryDto,
  PurchaseOrderInspectionDto,
} from '../dto/purchase-order/purchase-order-response.dto';
import { SupplierResponseDto } from '../../suppliers/dto/supplier-response.dto';
import { lineReceivingProgress, outstandingQty, purchaseOrderExpectedArrival } from './purchase-order-status.rules';

/** 검수마다 실제로 받은 품목. 창고를 옮긴 줄은 새 회차에 있으므로 원래 입고 기록의 저널로도 잇는다 */
export function inspectedSkusQuery(tx: DbTx, poIds: string[]) {
  const {
    inboundReceiptLines: lines,
    inboundReceipts: receipts,
    purchaseOrderInspections: inspections,
    purchaseOrderReceiptLines: links,
    stockEvents: events,
  } = wmsTables;

  return tx
    .select({
      poId: inspections.poId,
      inspectionId: inspections.id,
      inspectedAt: inspections.inspectedAt,
      skuId: links.skuId,
    })
    .from(inspections)
    .innerJoin(receipts, eq(receipts.id, inspections.receiptId))
    .innerJoin(links, eq(links.poId, inspections.poId))
    .innerJoin(lines, eq(lines.id, links.receiptLineId))
    .leftJoin(events, eq(events.id, lines.eventId))
    .where(
      and(
        inArray(inspections.poId, poIds),
        or(eq(lines.receiptId, inspections.receiptId), eq(events.journalId, receipts.journalId)),
      ),
    );
}

/**
 * 발주 조회. **읽기 전용** — 이 파일에 쓰기를 넣지 않는다.
 *
 * 헤더의 `expectedArrival` 은 컬럼이 아니라 **`ordered` 라인 ETA 의 MIN 파생**이다
 * (`purchaseOrderExpectedArrival`). 아직 실행 안 된 발주는 그래서 비어 있는 게 정상이다.
 * 산식을 바꾸려면 남은 수량이 있는 라인의 최소 ETA 를 검증하는 통합 스펙을 먼저 읽는다.
 *
 * 잠금 순서 불변식(PO 행 → 라인 행)은 쓰기 경로의 규약이라 여기엔 해당이 없다. 다만
 * **이 파일에 `.for('update')` 를 추가하는 순간 해당된다** — 그러면 Manager 로 옮길 것.
 */
@Injectable()
export class PurchaseOrderReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  /**
   * 발주 조회
   */
  async findById(poId: string, tx?: DbTx): Promise<PurchaseOrderResponse> {
    return this.dbService.run(async (trx: DbTx) => {
      const [po] = await trx
        .select()
        .from(wmsTables.purchaseOrders)
        .where(eq(wmsTables.purchaseOrders.id, poId))
        .limit(1);

      if (!po) {
        throw new NotFoundError(`Purchase order with ID ${poId} not found`);
      }

      const lines = await trx
        .select({
          skuId: wmsTables.purchaseOrderLines.skuId,
          quantity: wmsTables.purchaseOrderLines.quantity,
          unitPrice: wmsTables.purchaseOrderLines.unitPrice,
          status: wmsTables.purchaseOrderLines.status,
          orderedQty: wmsTables.purchaseOrderLines.orderedQty,
          expectedArrival: wmsTables.purchaseOrderLines.expectedArrival,
          orderedAt: wmsTables.purchaseOrderLines.orderedAt,
          orderedBy: wmsTables.purchaseOrderLines.orderedBy,
          unavailableReason: wmsTables.purchaseOrderLines.unavailableReason,
          receivedQty: wmsTables.purchaseOrderLines.receivedQty,
          closedReason: wmsTables.purchaseOrderLines.closedReason,
          closedAt: wmsTables.purchaseOrderLines.closedAt,
          skuName: wmsTables.skus.name,
          skuBarcode: sql<string>`(
                      SELECT barcode FROM sku_barcodes
                      WHERE sku_id = ${wmsTables.skus.id} AND is_primary = true
                      LIMIT 1
                    )`,
        })
        .from(wmsTables.purchaseOrderLines)
        .leftJoin(wmsTables.skus, eq(wmsTables.purchaseOrderLines.skuId, wmsTables.skus.id))
        .where(eq(wmsTables.purchaseOrderLines.poId, poId));

      const supplier = po.supplierId
        ? (() =>
            trx
              .select()
              .from(wmsTables.suppliers)
              .where(eq(wmsTables.suppliers.id, po.supplierId))
              .limit(1)
              .then((rows) => rows[0]))()
        : undefined;

      const supplierRow = await supplier;

      return {
        id: po.id,
        type: po.type as PurchaseOrderType,
        supplierId: po.supplierId,
        expectedArrival: purchaseOrderExpectedArrival(lines),
        status: po.status as PurchaseOrderStatus,
        createdAt: po.createdAt,
        updatedAt: po.updatedAt,
        lines: lines.map((line) => ({
          skuId: line.skuId,
          quantity: line.quantity,
          status: line.status,
          orderedQty: line.orderedQty,
          unitPrice: line.unitPrice,
          expectedArrival: line.expectedArrival,
          orderedAt: line.orderedAt,
          orderedBy: line.orderedBy,
          unavailableReason: line.unavailableReason,
          receivedQty: line.receivedQty,
          outstandingQty: outstandingQty(line),
          receivingProgress: lineReceivingProgress(line),
          closedReason: line.closedReason,
          closedAt: line.closedAt,
          sku: {
            name: line.skuName ?? '삭제된 상품',
            barcode: line.skuBarcode ?? '',
          },
        })),
        supplier: supplierRow ? SupplierResponseDto.fromDbRow(supplierRow) : undefined,
        discrepancySummary: (await this.discrepancySummaries([po.id], trx)).get(po.id) ?? null,
      };
    }, tx);
  }

  /**
   * 발주 목록 조회
   */
  async findMany(
    status?: PurchaseOrderStatus,
    type?: PurchaseOrderType,
    limit = 50,
    offset = 0,
    tx?: DbTx,
    hasDiscrepancy?: boolean,
  ): Promise<{ data: PurchaseOrderResponse[]; total: number }> {
    const conditions: SQL[] = [];

    if (hasDiscrepancy) {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM ${wmsTables.purchaseOrderInspections}
        INNER JOIN ${wmsTables.purchaseOrderInspectionDiscrepancies}
          ON ${wmsTables.purchaseOrderInspectionDiscrepancies.inspectionId} = ${wmsTables.purchaseOrderInspections.id}
        WHERE ${wmsTables.purchaseOrderInspections.poId} = ${wmsTables.purchaseOrders.id}
      )`);
    }

    if (status) {
      conditions.push(eq(wmsTables.purchaseOrders.status, status));
    }

    if (type) {
      conditions.push(eq(wmsTables.purchaseOrders.type, type));
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [{ total }] = await this.dbService.run(
      (trx) =>
        trx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(wmsTables.purchaseOrders)
          .where(where),
      tx,
    );
    const purchaseOrders = await this.dbService.run(
      async (trx) =>
        trx
          .select()
          .from(wmsTables.purchaseOrders)
          .where(where)
          .orderBy(desc(wmsTables.purchaseOrders.createdAt))
          .limit(limit)
          .offset(offset),
      tx,
    );
    const summaries = await this.dbService.run(
      (trx) =>
        this.discrepancySummaries(
          purchaseOrders.map((po) => po.id),
          trx,
        ),
      tx,
    );
    const results = [] as PurchaseOrderResponse[];
    for (const po of purchaseOrders) {
      const lines = await this.dbService.run(
        async (trx) =>
          trx
            .select({
              skuId: wmsTables.purchaseOrderLines.skuId,
              quantity: wmsTables.purchaseOrderLines.quantity,
              unitPrice: wmsTables.purchaseOrderLines.unitPrice,
              status: wmsTables.purchaseOrderLines.status,
              orderedQty: wmsTables.purchaseOrderLines.orderedQty,
              expectedArrival: wmsTables.purchaseOrderLines.expectedArrival,
              orderedAt: wmsTables.purchaseOrderLines.orderedAt,
              orderedBy: wmsTables.purchaseOrderLines.orderedBy,
              unavailableReason: wmsTables.purchaseOrderLines.unavailableReason,
              receivedQty: wmsTables.purchaseOrderLines.receivedQty,
              closedReason: wmsTables.purchaseOrderLines.closedReason,
              closedAt: wmsTables.purchaseOrderLines.closedAt,
              skuName: wmsTables.skus.name,
              skuBarcode: sql<string>`(
                      SELECT barcode FROM sku_barcodes
                      WHERE sku_id = ${wmsTables.skus.id} AND is_primary = true
                      LIMIT 1
                    )`,
            })
            .from(wmsTables.purchaseOrderLines)
            .leftJoin(wmsTables.skus, eq(wmsTables.purchaseOrderLines.skuId, wmsTables.skus.id))
            .where(eq(wmsTables.purchaseOrderLines.poId, po.id)),
        tx,
      );

      const supplier = po.supplierId
        ? await this.dbService.run(async (trx) => {
            const [row] = await trx
              .select()
              .from(wmsTables.suppliers)
              .where(eq(wmsTables.suppliers.id, po.supplierId!))
              .limit(1);
            return row;
          }, tx)
        : undefined;

      results.push({
        id: po.id,
        type: po.type as PurchaseOrderType,
        supplierId: po.supplierId,
        expectedArrival: purchaseOrderExpectedArrival(lines),
        status: po.status as PurchaseOrderStatus,
        createdAt: po.createdAt,
        updatedAt: po.updatedAt,
        lines: lines.map((line) => ({
          skuId: line.skuId,
          quantity: line.quantity,
          status: line.status,
          orderedQty: line.orderedQty,
          unitPrice: line.unitPrice,
          expectedArrival: line.expectedArrival,
          orderedAt: line.orderedAt,
          orderedBy: line.orderedBy,
          unavailableReason: line.unavailableReason,
          receivedQty: line.receivedQty,
          outstandingQty: outstandingQty(line),
          receivingProgress: lineReceivingProgress(line),
          closedReason: line.closedReason,
          closedAt: line.closedAt,
          sku: {
            name: line.skuName ?? '',
            barcode: line.skuBarcode ?? '',
          },
        })),
        supplier: supplier ? SupplierResponseDto.fromDbRow(supplier) : undefined,
        discrepancySummary: summaries.get(po.id) ?? null,
      });
    }

    return { data: results, total };
  }

  async findInspections(poId: string, tx?: DbTx): Promise<PurchaseOrderInspectionDto[]> {
    return this.dbService.run(async (trx) => {
      const inspections = await trx
        .select()
        .from(wmsTables.purchaseOrderInspections)
        .where(eq(wmsTables.purchaseOrderInspections.poId, poId))
        .orderBy(desc(wmsTables.purchaseOrderInspections.inspectedAt));
      if (inspections.length === 0) return [];

      const discrepancies = await this.discrepanciesOf(
        inspections.map((inspection) => inspection.id),
        trx,
      );

      return inspections.map((inspection) => ({
        id: inspection.id,
        inspectedAt: inspection.inspectedAt,
        inspectedBy: inspection.inspectedBy,
        supplierNotifiedAt: inspection.supplierNotifiedAt,
        supplierNotifiedBy: inspection.supplierNotifiedBy,
        discrepancies: discrepancies
          .filter((row) => row.inspectionId === inspection.id)
          .map(({ inspectionId: _inspectionId, ...row }) => row),
      }));
    }, tx);
  }

  async findInspection(inspectionId: string, tx?: DbTx): Promise<PurchaseOrderInspectionDto> {
    return this.dbService.run(async (trx) => {
      const [inspection] = await trx
        .select()
        .from(wmsTables.purchaseOrderInspections)
        .where(eq(wmsTables.purchaseOrderInspections.id, inspectionId))
        .limit(1);
      if (!inspection) throw new NotFoundError(`검수를 찾을 수 없습니다: ${inspectionId}`);

      const discrepancies = await this.discrepanciesOf([inspection.id], trx);

      return {
        id: inspection.id,
        inspectedAt: inspection.inspectedAt,
        inspectedBy: inspection.inspectedBy,
        supplierNotifiedAt: inspection.supplierNotifiedAt,
        supplierNotifiedBy: inspection.supplierNotifiedBy,
        discrepancies: discrepancies.map(({ inspectionId: _inspectionId, ...row }) => row),
      };
    }, tx);
  }

  private discrepanciesOf(inspectionIds: string[], trx: DbTx) {
    const d = wmsTables.purchaseOrderInspectionDiscrepancies;

    return trx
      .select({
        inspectionId: d.inspectionId,
        skuId: d.skuId,
        skuName: sql<string>`COALESCE(${wmsTables.skus.name}, '삭제된 상품')`,
        kind: d.kind,
        reason: d.reason,
        quantity: d.quantity,
      })
      .from(d)
      .leftJoin(wmsTables.skus, eq(wmsTables.skus.id, d.skuId))
      .where(inArray(d.inspectionId, inspectionIds))
      .orderBy(d.kind, wmsTables.skus.name);
  }

  private async discrepancySummaries(
    poIds: string[],
    trx: DbTx,
  ): Promise<Map<string, PurchaseOrderDiscrepancySummaryDto>> {
    if (poIds.length === 0) return new Map();

    const i = wmsTables.purchaseOrderInspections;
    const d = wmsTables.purchaseOrderInspectionDiscrepancies;
    const rows = await trx
      .select({
        poId: i.poId,
        inspectionCount: sql<number>`COUNT(DISTINCT ${i.id})::int`,
        unnotifiedCount: sql<number>`COUNT(DISTINCT ${i.id}) FILTER (WHERE ${i.supplierNotifiedAt} IS NULL)::int`,
        lastInspectedAt: sql<Date>`MAX(${i.inspectedAt})`,
      })
      .from(i)
      .innerJoin(d, eq(d.inspectionId, i.id))
      .where(inArray(i.poId, poIds))
      .groupBy(i.poId);
    const received = await inspectedSkusQuery(trx, poIds);
    const discrepancies = await trx
      .select({
        poId: i.poId,
        inspectionId: i.id,
        inspectedAt: i.inspectedAt,
        skuId: d.skuId,
        kind: d.kind,
        reason: d.reason,
        quantity: d.quantity,
      })
      .from(i)
      .innerJoin(d, eq(d.inspectionId, i.id))
      .where(inArray(i.poId, poIds));

    const latest = new Map<string, { inspectionId: string; at: number }>();
    for (const touch of [...received, ...discrepancies]) {
      const key = `${touch.poId}:${touch.skuId}`;
      const at = touch.inspectedAt.getTime();
      const seen = latest.get(key);
      if (!seen || at > seen.at || (at === seen.at && touch.inspectionId > seen.inspectionId))
        latest.set(key, { inspectionId: touch.inspectionId, at });
    }

    const current = discrepancies.filter(
      (row) => latest.get(`${row.poId}:${row.skuId}`)?.inspectionId === row.inspectionId,
    );

    return new Map(
      rows.map(({ poId, lastInspectedAt, ...summary }) => {
        const mine = current.filter((row) => row.poId === poId);
        const sum = (kind: 'short' | 'over') =>
          mine.filter((row) => row.kind === kind).reduce((total, row) => total + row.quantity, 0);

        return [
          poId,
          {
            ...summary,
            discrepancyCount: mine.length,
            shortQty: sum('short'),
            overQty: sum('over'),
            lastInspectedAt: new Date(lastInspectedAt),
            current: mine.map(({ skuId, kind, reason, quantity }) => ({ skuId, kind, reason, quantity })),
          },
        ];
      }),
    );
  }
}
