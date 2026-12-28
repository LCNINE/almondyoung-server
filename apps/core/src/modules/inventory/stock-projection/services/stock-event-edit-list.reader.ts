import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DbService, InjectTypedDb } from '@app/db';
import { original } from '../../core/services/stock-event-edits';
import { wmsSchema, wmsTables, type DbTx } from '../../schema/inventory.schema';
import {
  StockEventEditListQueryDto,
  StockEventEditListResponseDto,
  StockEventEditSideDto,
} from '../dto/stock-event-edit-list.dto';
import { shownSupplierId } from './shown-supplier';
import { eventTypeOf, likePattern } from './stock-event-list';
import { withinDays } from './stock-event-list.reader';

const { skuGroups, skus, stockEventEdits: edits, suppliers, warehouses } = wmsTables;

export function stockEventEditListQuery(tx: DbTx, query: StockEventEditListQueryDto) {
  const { kind, from, to, search, page, limit } = query;
  const warehouseBefore = alias(warehouses, 'warehouse_before');
  const warehouseAfter = alias(warehouses, 'warehouse_after');
  const supplierBefore = alias(suppliers, 'supplier_before');
  const supplierAfter = alias(suppliers, 'supplier_after');
  const keyword = search?.trim();
  const pattern = keyword ? likePattern(keyword) : undefined;
  const conditions = and(
    eq(edits.kind, kind),
    withinDays(edits.createdAt, from, to),
    pattern
      ? or(
          ilike(skuGroups.name, pattern),
          ilike(skus.name, pattern),
          ilike(supplierBefore.name, pattern),
          ilike(supplierAfter.name, pattern),
        )
      : undefined,
  );

  return {
    rows: tx
      .select({
        id: edits.id,
        eventId: edits.eventId,
        work: edits.work,
        actorId: edits.actorId,
        createdAt: edits.createdAt,
        occurredAt: original.occurredAt,
        transitionType: original.transitionType,
        reason: original.reason,
        groupName: skuGroups.name,
        skuName: skus.name,
        warehouseIdBefore: edits.warehouseIdBefore,
        warehouseIdAfter: edits.warehouseIdAfter,
        warehouseNameBefore: warehouseBefore.name,
        warehouseNameAfter: warehouseAfter.name,
        supplierIdBefore: supplierBefore.id,
        supplierIdAfter: supplierAfter.id,
        supplierNameBefore: supplierBefore.name,
        supplierNameAfter: supplierAfter.name,
        quantityBefore: edits.quantityBefore,
        quantityAfter: edits.quantityAfter,
        stockQtyBefore: edits.stockQtyBefore,
        stockQtyAfter: edits.stockQtyAfter,
        unitCostBefore: edits.unitCostBefore,
        unitCostAfter: edits.unitCostAfter,
      })
      .from(edits)
      .innerJoin(original, eq(original.id, edits.eventId))
      .innerJoin(skus, eq(skus.id, original.skuId))
      .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
      .leftJoin(warehouseBefore, eq(warehouseBefore.id, edits.warehouseIdBefore))
      .leftJoin(warehouseAfter, eq(warehouseAfter.id, edits.warehouseIdAfter))
      .leftJoin(supplierBefore, eq(supplierBefore.id, shownSupplierId(edits.supplierIdBefore)))
      .leftJoin(supplierAfter, eq(supplierAfter.id, shownSupplierId(edits.supplierIdAfter)))
      .where(conditions)
      .orderBy(desc(edits.createdAt), desc(edits.id))
      .limit(limit)
      .offset((page - 1) * limit),
    total: tx
      .select({ total: sql<number>`count(*)::int` })
      .from(edits)
      .innerJoin(original, eq(original.id, edits.eventId))
      .innerJoin(skus, eq(skus.id, original.skuId))
      .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
      .leftJoin(supplierBefore, eq(supplierBefore.id, shownSupplierId(edits.supplierIdBefore)))
      .leftJoin(supplierAfter, eq(supplierAfter.id, shownSupplierId(edits.supplierIdAfter)))
      .where(conditions),
  };
}

type EditRow = Awaited<ReturnType<typeof stockEventEditListQuery>['rows']>[number];

export function toStockEventEditRow(row: EditRow, includeCost: boolean) {
  const sideOf = (side: Omit<StockEventEditSideDto, 'unitCost'>, unitCost: number | null): StockEventEditSideDto =>
    includeCost ? { ...side, unitCost } : side;

  return {
    id: row.id,
    eventId: row.eventId,
    work: row.work,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
    occurredAt: row.occurredAt.toISOString(),
    type: eventTypeOf(row.transitionType, row.reason),
    groupName: row.groupName,
    skuName: row.skuName,
    before: sideOf(
      {
        warehouseId: row.warehouseIdBefore,
        warehouseName: row.warehouseNameBefore,
        supplierId: row.supplierIdBefore,
        supplierName: row.supplierNameBefore,
        quantity: row.quantityBefore,
        stockQty: row.stockQtyBefore,
      },
      row.unitCostBefore,
    ),
    after: sideOf(
      {
        warehouseId: row.warehouseIdAfter,
        warehouseName: row.warehouseNameAfter,
        supplierId: row.supplierIdAfter,
        supplierName: row.supplierNameAfter,
        quantity: row.quantityAfter,
        stockQty: row.stockQtyAfter,
      },
      row.unitCostAfter,
    ),
  };
}

@Injectable()
export class StockEventEditListReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async listStockEventEdits(
    query: StockEventEditListQueryDto,
    { includeCost }: { includeCost: boolean },
    tx?: DbTx,
  ): Promise<StockEventEditListResponseDto> {
    return this.dbService.run(async (trx) => {
      const queries = stockEventEditListQuery(trx, query);
      const rows = await queries.rows;
      const [{ total }] = await queries.total;

      return { data: rows.map((row) => toStockEventEditRow(row, includeCost)), total };
    }, tx);
  }
}
