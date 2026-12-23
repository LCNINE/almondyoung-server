import { createHash } from 'crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias, AnyPgColumn, unionAll } from 'drizzle-orm/pg-core';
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

type RowKind = ShelfHistoryItemDto['kind'];

interface Position {
  /** 마이크로초까지 적은 UTC 시각 — JS Date 로 옮기면 밀리초 아래가 잘려 줄이 빠진다. */
  at: string;
  id: string;
  kind: RowKind;
}

/** 정해진 선반 변경과 물건 옮김을 최근 것부터 한 쪽씩 읽는다. */
export async function readShelfHistory(tx: DbTx, query: ShelfHistoryQuery): Promise<ShelfHistoryResponseDto> {
  const scope = scopeOf(query);
  const after = query.cursor === undefined ? null : decodeCursor(query.cursor, scope);
  const rows = (await readRows(tx, query, after)).sort(newestFirst);
  const page = rows.slice(0, SHELF_HISTORY_PAGE_SIZE);
  const last = page.at(-1);
  const cancelers = await readPutawayCancelers(
    tx,
    page.filter((row) => row.isReversal).map((row) => row.id),
  );

  return {
    items: page.map(({ at, isReversal, ...row }) => ({
      ...row,
      occurredAt: new Date(at).toISOString(),
      actorId: isReversal ? (cancelers.get(row.id) ?? null) : row.actorId,
    })),
    nextCursor: last && rows.length > page.length ? encodeCursor(last, scope) : null,
  };
}

/** 두 표를 따로 읽으면 그 사이에 저장된 변경의 한쪽만 보일 수 있어 한 문장으로 읽는다. */
async function readRows(tx: DbTx, query: ShelfHistoryQuery, after: Position | null) {
  if (query.kind === 'usual') return usualChanges(tx, query, after);
  if (query.kind === 'move') return moves(tx, query, after);

  return unionAll(usualChanges(tx, query, after), moves(tx, query, after));
}

function usualChanges(tx: DbTx, query: ShelfHistoryQuery, after: Position | null) {
  const changes = wmsTables.skuShelfChanges;

  return tx
    .select({
      id: changes.id,
      kind: sql<RowKind>`'usual'::text`,
      at: utcMicros(changes.occurredAt),
      fromCode: sql<string | null>`${changes.fromCode}::text`,
      toCode: sql<string | null>`${changes.toCode}::text`,
      quantity: sql<number | null>`null::integer`,
      actorId: sql<string | null>`${changes.actorId}`,
      isReversal: sql<boolean>`false`,
    })
    .from(changes)
    .where(
      and(
        eq(changes.skuId, query.skuId),
        eq(changes.warehouseId, query.warehouseId),
        olderThan(changes.occurredAt, changes.id, 'usual', after),
      ),
    )
    .orderBy(desc(changes.occurredAt), desc(changes.id))
    .limit(SHELF_HISTORY_PAGE_SIZE + 1);
}

/**
 * 같은 창고 안에서 정상 재고의 자리가 바뀐 이동. 되돌린 이동은 원장에서 원래 이벤트가 남고 반대 방향 이동이 하나 더 쌓이므로
 * 둘 다 실제 있었던 이동으로 보인다. 다른 창고로 떠난 재고(IN_TRANSFER)는 자리를 옮긴 것이 아니라 뺀다.
 */
function moves(tx: DbTx, query: ShelfHistoryQuery, after: Position | null) {
  const events = wmsTables.stockEvents;
  const journals = wmsTables.stockJournals;
  const from = alias(wmsTables.locations, 'from_location');
  const to = alias(wmsTables.locations, 'to_location');
  // 되돌린 이벤트는 원래 저널을 물려받고, 옛 이동(v1)의 저널에는 본문으로 받은 작업자가 적혀 있다.
  const actorId = sql<string | null>`case when ${events.reversalOfEventId} is not null then null
    when ${journals.sourceType} = 'MOVEMENT' and coalesce(${events.idempotencyKey}, '') !~ '^movement[.][a-z-]+[.]v2:' then null
    else ${journals.actorId} end`;

  return tx
    .select({
      id: events.id,
      kind: sql<RowKind>`'move'::text`,
      at: utcMicros(events.occurredAt),
      fromCode: placeName(from),
      toCode: placeName(to),
      quantity: sql<number | null>`${events.quantity}`,
      actorId,
      isReversal: sql<boolean>`${events.reversalOfEventId} is not null`,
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
        olderThan(events.occurredAt, events.id, 'move', after),
      ),
    )
    .orderBy(desc(events.occurredAt), desc(events.id))
    .limit(SHELF_HISTORY_PAGE_SIZE + 1);
}

/** 되돌린 이벤트 가운데 적치 취소인 것의 취소한 사람. */
async function readPutawayCancelers(tx: DbTx, eventIds: string[]): Promise<Map<string | null, string | null>> {
  if (eventIds.length === 0) return new Map();

  const logs = wmsTables.inboundWorkLogs;
  const rows = await tx
    .select({ eventId: logs.cancelEventId, canceledBy: logs.canceledBy })
    .from(logs)
    .where(inArray(logs.cancelEventId, eventIds));

  return new Map(rows.map((row) => [row.eventId, row.canceledBy]));
}

function placeName(place: Record<'code' | 'displayName' | 'isSystem' | 'systemRole', AnyPgColumn>) {
  return sql<string | null>`case when ${place.systemRole} = 'inbound_default' then '입고존'
    when ${place.isSystem} then coalesce(${place.displayName}, ${place.code})
    else ${place.code} end`;
}

function utcMicros(column: AnyPgColumn) {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** 순서는 시각, id, 종류. 종류는 표마다 하나라서 커서보다 뒤 종류면 시각과 id 가 같은 줄도 넣는다. */
function olderThan(occurredAt: AnyPgColumn, id: AnyPgColumn, kind: RowKind, after: Position | null) {
  if (!after) return undefined;

  const operator = kind < after.kind ? sql`<=` : sql`<`;

  return sql`(${occurredAt}, ${id}) ${operator} (${after.at}::timestamptz, ${after.id}::uuid)`;
}

function newestFirst(a: Position, b: Position): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;

  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  if (a.kind !== b.kind) return a.kind < b.kind ? 1 : -1;

  return 0;
}

function scopeOf({ skuId, warehouseId, kind }: ShelfHistoryQuery): string {
  return createHash('sha256')
    .update(JSON.stringify([skuId, warehouseId, kind]))
    .digest('base64url');
}

function encodeCursor({ at, id, kind }: Position, scope: string): string {
  return Buffer.from(JSON.stringify([scope, at, id, kind])).toString('base64url');
}

function decodeCursor(cursor: string, scope: string): Position {
  const [, at, id, kind] = parseCursor(cursor);

  if (isUtcMicros(at) && typeof id === 'string' && UUID_PATTERN.test(id) && (kind === 'usual' || kind === 'move')) {
    const position = { at, id, kind } satisfies Position;

    // 범위, 값 개수, 글자까지 우리가 만든 그대로인 커서만 받는다.
    if (encodeCursor(position, scope) === cursor) return position;
  }

  throw new BadRequestError('선반 내역을 처음부터 다시 불러와 주세요');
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
  // postgres 에는 0년이 없다.
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) return false;

  const date = new Date(value);

  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 23) === value.slice(0, 23);
}
