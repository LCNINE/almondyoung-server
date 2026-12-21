import { Injectable } from '@nestjs/common';
import { asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../schema/inventory.schema';
import { labelQueueLines } from './label-queue.schema';
import type { LabelQueueLineDto, LabelQueueSort } from './label-queue.dto';

@Injectable()
export class LabelQueueReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(sort: LabelQueueSort, tx?: DbTx): Promise<LabelQueueLineDto[]> {
    return this.dbService.run((trx) => this.select(trx, sort), tx);
  }

  async get(id: string, tx?: DbTx): Promise<LabelQueueLineDto | undefined> {
    return this.dbService.run(async (trx) => {
      const [line] = await this.select(trx, 'created', eq(labelQueueLines.id, id));

      return line;
    }, tx);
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
