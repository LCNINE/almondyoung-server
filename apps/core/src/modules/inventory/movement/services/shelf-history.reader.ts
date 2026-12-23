import { createHash } from 'crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { alias, AnyPgColumn } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import { ShelfHistoryItemDto, ShelfHistoryKind, ShelfHistoryResponseDto } from '../dto/shelf-history.dto';

export const SHELF_HISTORY_PAGE_SIZE = 50;

export interface ShelfHistoryQuery {
  skuId: string;
  warehouseId: string;
  kind: ShelfHistoryKind;
  cursor?: string;
}

interface Position {
  /** 마이크로초까지 적은 UTC 시각 — JS Date 로 옮기면 밀리초 아래가 잘려 줄이 빠진다. */
  at: string;
  id: string;
}

type HistoryRow = Position & Omit<ShelfHistoryItemDto, 'id' | 'occurredAt'>;

interface PlaceFacts {
  code: string | null;
  displayName: string | null;
  isSystem: boolean | null;
  systemRole: string | null;
}

/** 정해진 선반 변경과 물건 옮김을 최근 것부터 한 쪽씩 읽는다. */
export async function readShelfHistory(tx: DbTx, query: ShelfHistoryQuery): Promise<ShelfHistoryResponseDto> {
  const scope = scopeOf(query);
  const after = query.cursor === undefined ? null : decodeCursor(query.cursor, scope);
  const usual = query.kind === 'move' ? [] : await readUsualChanges(tx, query, after);
  const moves = query.kind === 'usual' ? [] : await readMoves(tx, query, after);
  const rows = [...usual, ...moves].sort(newestFirst);
  const page = rows.slice(0, SHELF_HISTORY_PAGE_SIZE);
  const last = page.at(-1);

  return {
    items: page.map(({ at, ...row }) => ({ ...row, occurredAt: new Date(at).toISOString() })),
    nextCursor: last && rows.length > page.length ? encodeCursor(last, scope) : null,
  };
}

async function readUsualChanges(tx: DbTx, query: ShelfHistoryQuery, after: Position | null): Promise<HistoryRow[]> {
  const changes = wmsTables.skuShelfChanges;
  const rows = await tx
    .select({
      id: changes.id,
      at: utcMicros(changes.occurredAt),
      fromCode: changes.fromCode,
      toCode: changes.toCode,
      actorId: changes.actorId,
    })
    .from(changes)
    .where(
      and(
        eq(changes.skuId, query.skuId),
        eq(changes.warehouseId, query.warehouseId),
        olderThan(changes.occurredAt, changes.id, after),
      ),
    )
    .orderBy(desc(changes.occurredAt), desc(changes.id))
    .limit(SHELF_HISTORY_PAGE_SIZE + 1);

  return rows.map((row) => ({ ...row, kind: 'usual', quantity: null }));
}

/**
 * 같은 창고 안에서 정상 재고의 자리가 바뀐 이동. 되돌린 이동은 원장에서 원래 이벤트가 남고 반대 방향 이동이 하나 더 쌓이므로
 * 둘 다 실제 있었던 이동으로 보인다. 다른 창고로 떠난 재고(IN_TRANSFER)는 자리를 옮긴 것이 아니라 뺀다.
 */
async function readMoves(tx: DbTx, query: ShelfHistoryQuery, after: Position | null): Promise<HistoryRow[]> {
  const events = wmsTables.stockEvents;
  const journals = wmsTables.stockJournals;
  const from = alias(wmsTables.locations, 'from_location');
  const to = alias(wmsTables.locations, 'to_location');
  const rows = await tx
    .select({
      id: events.id,
      at: utcMicros(events.occurredAt),
      quantity: events.quantity,
      actorId: journals.actorId,
      from: { code: from.code, displayName: from.displayName, isSystem: from.isSystem, systemRole: from.systemRole },
      to: { code: to.code, displayName: to.displayName, isSystem: to.isSystem, systemRole: to.systemRole },
    })
    .from(events)
    .leftJoin(journals, eq(journals.id, events.journalId))
    .leftJoin(from, eq(from.id, events.fromLocationId))
    .leftJoin(to, eq(to.id, events.toLocationId))
    .where(
      and(
        eq(events.skuId, query.skuId),
        eq(events.transitionType, 'MOVE'),
        eq(events.fromWarehouseId, query.warehouseId),
        eq(events.toWarehouseId, query.warehouseId),
        eq(events.fromState, 'ON_HAND'),
        eq(events.toState, 'ON_HAND'),
        eq(events.eventStatus, 'POSTED'),
        isNull(events.voidedByEventId),
        olderThan(events.occurredAt, events.id, after),
      ),
    )
    .orderBy(desc(events.occurredAt), desc(events.id))
    .limit(SHELF_HISTORY_PAGE_SIZE + 1);

  return rows.map(({ from: left, to: entered, ...row }) => ({
    ...row,
    kind: 'move',
    fromCode: placeName(left),
    toCode: placeName(entered),
  }));
}

function placeName(place: PlaceFacts | null): string | null {
  if (!place) return null;

  if (place.systemRole === 'inbound_default') return '입고존';

  return place.isSystem ? (place.displayName ?? place.code) : place.code;
}

function utcMicros(column: AnyPgColumn) {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

function olderThan(occurredAt: AnyPgColumn, id: AnyPgColumn, after: Position | null) {
  return after ? sql`(${occurredAt}, ${id}) < (${after.at}::timestamptz, ${after.id}::uuid)` : undefined;
}

function newestFirst(a: Position, b: Position): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;

  return a.id < b.id ? 1 : -1;
}

function scopeOf({ skuId, warehouseId, kind }: ShelfHistoryQuery): string {
  return createHash('sha256')
    .update(JSON.stringify([skuId, warehouseId, kind]))
    .digest('base64url');
}

function encodeCursor({ at, id }: Position, scope: string): string {
  return Buffer.from(JSON.stringify([scope, at, id])).toString('base64url');
}

function decodeCursor(cursor: string, scope: string): Position {
  const [cursorScope, at, id] = parseCursor(cursor);

  if (cursorScope !== scope || !isUtcMicros(at) || typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    throw new BadRequestError('선반 내역을 처음부터 다시 불러와 주세요');
  }

  return { at, id };
}

function parseCursor(cursor: string): unknown[] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));

    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function isUtcMicros(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) return false;

  const date = new Date(value);

  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 23) === value.slice(0, 23);
}
