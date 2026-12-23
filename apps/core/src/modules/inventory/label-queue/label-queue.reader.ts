import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../schema/inventory.schema';
import { labelQueueLines } from './label-queue.schema';
import type { LabelQueueLandedDto, LabelQueueLineDto, LabelQueueSort } from './label-queue.dto';
import { resolveUsualShelves, usualShelfFields } from '../core/services/usual-shelf';

interface LandedRow {
  code: string | null;
  isSystem: boolean | null;
  quantity: number;
  putawayQty: number;
  returnedQty: number;
  canceledQty: number;
}

export function landedOf(row: LandedRow | undefined): LabelQueueLandedDto | null {
  if (!row || row.code === null) return null;

  const remaining = row.quantity - row.putawayQty - row.returnedQty - row.canceledQty;

  if (remaining <= 0) return null;

  return row.isSystem ? { code: null, pending: true } : { code: row.code, pending: false };
}

@Injectable()
export class LabelQueueReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(sort: LabelQueueSort, tx?: DbTx): Promise<LabelQueueLineDto[]> {
    return this.dbService.run((trx) => this.select(trx, sort), tx);
  }

  /** 줄마다 이 창고의 정해진 선반을 붙이고, 입고됨 줄에는 들어간 곳을 붙인다. */
  async listForWarehouse(sort: LabelQueueSort, warehouseId: string, tx?: DbTx): Promise<LabelQueueLineDto[]> {
    return this.dbService.run(async (trx) => {
      const lines = await this.select(trx, sort);
      const usual = await resolveUsualShelves(
        trx,
        lines.map((line) => line.skuId),
        warehouseId,
      );
      const landed = await this.readLatestReceipts(
        trx,
        lines.filter((line) => line.received).map((line) => line.skuId),
        warehouseId,
      );

      return lines.map((line) => ({
        ...line,
        ...usualShelfFields(usual.get(line.skuId)),
        landed: line.received ? landedOf(landed.get(line.skuId)) : null,
      }));
    }, tx);
  }

  async get(id: string, tx?: DbTx): Promise<LabelQueueLineDto | undefined> {
    return this.dbService.run(async (trx) => {
      const [line] = await this.select(trx, 'created', eq(labelQueueLines.id, id));

      return line;
    }, tx);
  }

  private async readLatestReceipts(trx: DbTx, skuIds: string[], warehouseId: string): Promise<Map<string, LandedRow>> {
    if (skuIds.length === 0) return new Map();

    const { inboundReceiptLines, inboundReceipts, locations } = wmsTables;
    const rows = await trx
      .selectDistinctOn([inboundReceiptLines.skuId], {
        skuId: inboundReceiptLines.skuId,
        code: locations.code,
        isSystem: locations.isSystem,
        quantity: inboundReceiptLines.quantity,
        putawayQty: inboundReceiptLines.putawayFromOriginQty,
        returnedQty: inboundReceiptLines.returnedQty,
        canceledQty: inboundReceiptLines.canceledQty,
      })
      .from(inboundReceiptLines)
      .innerJoin(inboundReceipts, eq(inboundReceipts.id, inboundReceiptLines.receiptId))
      .leftJoin(
        locations,
        and(
          eq(locations.id, inboundReceiptLines.originLocationId),
          eq(locations.warehouseId, inboundReceipts.warehouseId),
        ),
      )
      .where(
        and(
          inArray(inboundReceiptLines.skuId, skuIds),
          eq(inboundReceipts.warehouseId, warehouseId),
          eq(inboundReceipts.status, 'posted'),
          lt(inboundReceiptLines.canceledQty, inboundReceiptLines.quantity),
        ),
      )
      .orderBy(
        inboundReceiptLines.skuId,
        desc(inboundReceipts.occurredAt),
        desc(inboundReceiptLines.createdAt),
        desc(inboundReceiptLines.id),
      );

    return new Map(rows.map((row) => [row.skuId, row]));
  }

  private async select(trx: DbTx, sort: LabelQueueSort, where?: SQL): Promise<LabelQueueLineDto[]> {
    const { skus, skuGroups, skuBarcodes, skuSuppliers, suppliers } = wmsTables;
    const supplierName = trx
      .select({ name: sql<string>`min(${suppliers.name})` })
      .from(skuSuppliers)
      .innerJoin(suppliers, eq(suppliers.id, skuSuppliers.supplierId))
      .where(eq(skuSuppliers.skuId, skus.id));
    const primaryBarcode = trx
      .select({ barcode: skuBarcodes.barcode })
      .from(skuBarcodes)
      .where(eq(skuBarcodes.skuId, skus.id))
      .orderBy(desc(skuBarcodes.isPrimary), asc(skuBarcodes.barcode))
      .limit(1);
    const productName = sql<string>`coalesce(${skuGroups.name}, ${skus.name})`;
    const supplier = sql<string | null>`(${supplierName})`;

    const order: SQL[] =
      sort === 'name'
        ? [asc(productName), asc(skus.name)]
        : sort === 'supplier'
          ? [sql`${supplier} asc nulls last`, asc(productName), asc(skus.name)]
          : [];

    const rows = await trx
      .select({
        id: labelQueueLines.id,
        skuId: labelQueueLines.skuId,
        skuCode: skus.code,
        barcode: sql<string | null>`(${primaryBarcode})`,
        productName,
        optionName: skus.name,
        supplierName: supplier,
        received: labelQueueLines.received,
        copies: labelQueueLines.copies,
        deleted: skus.isDeleted,
        createdAt: labelQueueLines.createdAt,
      })
      .from(labelQueueLines)
      .innerJoin(skus, eq(skus.id, labelQueueLines.skuId))
      .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
      .where(where)
      .orderBy(...order, asc(labelQueueLines.createdAt), asc(labelQueueLines.id));

    return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
  }
}
