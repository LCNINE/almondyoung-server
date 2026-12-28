import { Injectable } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { DbService, InjectTypedDb } from '@app/db';
import { original, receiptLine, remainingQuantitySql } from '../../core/services/stock-event-edits';
import { wmsSchema, wmsTables, type DbTx } from '../../schema/inventory.schema';
import { placeName } from '../../shared/location/place-name';
import { readPrimaryBarcodes } from '../../sku-catalog/services/sku-primary-barcode';
import { StockEventListQueryDto, StockEventListResponseDto } from '../dto/stock-event-list.dto';
import { shownSupplierId } from './shown-supplier';
import {
  kstDayRange,
  likePattern,
  MANUAL_OUT_REASON,
  MANUAL_OUT_REASON_PREFIX,
  toStockEventListRows,
  toStockEventTotals,
  transitionsOf,
  type StockEventListType,
  type StockEventNoteStatus,
} from './stock-event-list';

type Direction = 'in' | 'out' | 'move';

const {
  inboundReceipts,
  locations,
  skuBarcodes,
  skuGroups,
  skus,
  stockEventDetails,
  stockEventNotes,
  stockJournals,
  suppliers,
  warehouses,
} = wmsTables;

export function withinDays(column: AnyPgColumn, from: string | undefined, to: string | undefined): SQL | undefined {
  if (!from || !to) return undefined;

  const { start, end } = kstDayRange(from, to);

  return and(gte(column, start), lt(column, end));
}

function ofType(type: StockEventListType | undefined): SQL | undefined {
  const reason = sql`coalesce(${original.reason}, '')`;
  const manualOut = sql`(${original.transitionType} = 'ADJUST_DOWN' and (${reason} = ${MANUAL_OUT_REASON} or ${reason} like ${`${MANUAL_OUT_REASON_PREFIX}%`}))`;
  const transitions = inArray(original.transitionType, transitionsOf(type));

  if (type === 'out') return or(transitions, manualOut);
  if (type === 'adjust') return and(transitions, sql`not ${manualOut}`);

  return transitions;
}

function matchesSearch(tx: DbTx, { search, searchBy }: Pick<StockEventListQueryDto, 'search' | 'searchBy'>) {
  const keyword = search?.trim();

  if (!keyword) return undefined;

  const pattern = likePattern(keyword);
  const conditions = {
    supplier: ilike(suppliers.name, pattern),
    product: ilike(sql`coalesce(${skuGroups.name}, ${skus.name})`, pattern),
    option: ilike(skus.name, pattern),
    barcode: exists(
      tx
        .select({ one: sql`1` })
        .from(skuBarcodes)
        .where(and(eq(skuBarcodes.skuId, original.skuId), ilike(skuBarcodes.barcode, pattern))),
    ),
  };

  return searchBy === 'all' ? or(...Object.values(conditions)) : conditions[searchBy];
}

function directionSql(
  { fromWarehouseId, toWarehouseId }: Record<'fromWarehouseId' | 'toWarehouseId', AnyPgColumn>,
  warehouseId: string | undefined,
): SQL<Direction> {
  const inner = warehouseId
    ? and(eq(fromWarehouseId, warehouseId), eq(toWarehouseId, warehouseId))
    : and(isNotNull(fromWarehouseId), isNotNull(toWarehouseId));
  const leaves = warehouseId ? eq(fromWarehouseId, warehouseId) : isNull(toWarehouseId);

  return sql<Direction>`case when ${inner} then 'move' when ${leaves} then 'out' else 'in' end`;
}

export function stockEventListQueries(tx: DbTx, query: StockEventListQueryDto) {
  const { warehouseId, supplierId, actorId, noteStatus, eventId, page, limit } = query;
  const earlierLine = alias(wmsTables.inboundReceiptLines, 'earlier_line');
  const memo = sql<
    string | null
  >`case when ${receiptLine.id} is not null then ${receiptLine.memo} else ${stockEventDetails.memo} end`;
  const hasMemo = sql`coalesce(btrim(${memo}), '') <> ''`;
  const hasDoneNote = exists(
    tx
      .select({ one: sql`1` })
      .from(stockEventNotes)
      .where(eq(stockEventNotes.eventId, original.id)),
  );
  const noteStatusSql = sql<StockEventNoteStatus>`case
    when not (${hasMemo}) and ${hasDoneNote} then 'done'
    when ${stockEventDetails.inProgress} then 'in_progress'
    else 'none' end`;
  const eventLocationId = sql`case when ${original.toWarehouseId} = ${warehouses.id} then ${original.toLocationId} else ${original.fromLocationId} end`;

  const matched = tx
    .select({
      id: original.id,
      occurredAt: original.occurredAt,
      recordedAt: original.recordedAt,
      transitionType: original.transitionType,
      reason: original.reason,
      fromWarehouseId: original.fromWarehouseId,
      toWarehouseId: original.toWarehouseId,
      quantity: remainingQuantitySql.as('remaining'),
      unitCost: stockEventDetails.unitCost,
      skuId: original.skuId,
      skuName: sql<string>`${skus.name}`.as('sku_name'),
      groupName: sql<string | null>`${skuGroups.name}`.as('group_name'),
      warehouseId: sql<string>`${warehouses.id}`.as('shown_warehouse_id'),
      warehouseName: sql<string>`${warehouses.name}`.as('warehouse_name'),
      supplierId: sql<string | null>`${suppliers.id}`.as('shown_supplier_id'),
      supplierName: sql<string | null>`${suppliers.name}`.as('supplier_name'),
      locationCode: sql<string | null>`${locations.code}`.as('location_code'),
      locationName: placeName(locations).as('location_name'),
      actorId: stockJournals.actorId,
      receiptId: receiptLine.receiptId,
      lineId: sql<string | null>`${receiptLine.id}`.as('line_id'),
      source: receiptLine.source,
      memo: memo.as('current_memo'),
      noteStatus: noteStatusSql.as('note_status'),
      hasNote: sql<boolean>`(${hasMemo} or ${hasDoneNote})`.as('has_note'),
    })
    .from(original)
    .innerJoin(skus, eq(skus.id, original.skuId))
    .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
    .leftJoin(stockJournals, eq(stockJournals.id, original.journalId))
    .leftJoin(stockEventDetails, eq(stockEventDetails.eventId, original.id))
    .leftJoin(
      receiptLine,
      and(
        eq(receiptLine.eventId, original.id),
        // 한 기록에 회차 줄이 둘인 옛 데이터는 먼저 생긴 줄만 쓴다
        notExists(
          tx
            .select({ one: sql`1` })
            .from(earlierLine)
            .where(
              and(
                eq(earlierLine.eventId, original.id),
                sql`(${earlierLine.createdAt}, ${earlierLine.id}) < (${receiptLine.createdAt}, ${receiptLine.id})`,
              ),
            ),
        ),
      ),
    )
    .leftJoin(inboundReceipts, eq(inboundReceipts.id, receiptLine.receiptId))
    .innerJoin(
      warehouses,
      eq(
        warehouses.id,
        warehouseId ??
          sql`coalesce(${inboundReceipts.warehouseId}, ${original.toWarehouseId}, ${original.fromWarehouseId})`,
      ),
    )
    .leftJoin(suppliers, eq(suppliers.id, shownSupplierId(stockEventDetails.supplierId)))
    .leftJoin(locations, eq(locations.id, sql`coalesce(${receiptLine.originLocationId}, ${eventLocationId})`))
    .where(
      and(
        eq(original.eventStatus, 'POSTED'),
        isNull(original.reversalOfEventId),
        isNull(original.correctsEventId),
        ofType(query.type),
        withinDays(original.occurredAt, query.from, query.to),
        withinDays(original.recordedAt, query.recordedFrom, query.recordedTo),
        warehouseId
          ? or(
              eq(inboundReceipts.warehouseId, warehouseId),
              and(
                isNull(receiptLine.id),
                or(eq(original.fromWarehouseId, warehouseId), eq(original.toWarehouseId, warehouseId)),
              ),
            )
          : undefined,
        eventId ? eq(original.id, eventId) : undefined,
        supplierId ? eq(suppliers.id, supplierId) : undefined,
        actorId ? eq(stockJournals.actorId, actorId) : undefined,
        noteStatus ? eq(noteStatusSql, noteStatus) : undefined,
        matchesSearch(tx, query),
      ),
    )
    .as('matched');
  const isLeft = gt(matched.quantity, 0);
  const directionOf = directionSql(matched, warehouseId);
  const sumOf = (value: SQL, direction: Direction) =>
    sql<number>`coalesce(sum(${value}) filter (where ${directionOf} =${direction}), 0)`.mapWith(Number);
  const quantity = sql`${matched.quantity}`;
  const amount = sql`${matched.quantity}::numeric * ${matched.unitCost}`;

  return {
    rows: tx
      .select()
      .from(matched)
      .where(isLeft)
      .orderBy(desc(matched.occurredAt), desc(matched.id))
      .limit(limit)
      .offset((page - 1) * limit),
    totals: tx
      .select({
        total: sql<number>`count(*)::int`,
        inQty: sumOf(quantity, 'in'),
        outQty: sumOf(quantity, 'out'),
        moveQty: sumOf(quantity, 'move'),
        inAmount: sumOf(amount, 'in'),
        outAmount: sumOf(amount, 'out'),
      })
      .from(matched)
      .where(isLeft),
  };
}

@Injectable()
export class StockEventListReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async listWarehouseEvents(
    query: StockEventListQueryDto,
    { includeCost }: { includeCost: boolean },
    tx?: DbTx,
  ): Promise<StockEventListResponseDto> {
    return this.dbService.run(async (trx) => {
      const queries = stockEventListQueries(trx, query);
      const rows = await queries.rows;
      const [{ total, ...totals }] = await queries.totals;
      const barcodes = await readPrimaryBarcodes(
        trx,
        rows.map((row) => row.skuId),
      );

      return {
        data: toStockEventListRows(rows, { includeCost, askedWarehouseId: query.warehouseId }, barcodes),
        total,
        totals: toStockEventTotals(totals, includeCost),
      };
    }, tx);
  }
}
