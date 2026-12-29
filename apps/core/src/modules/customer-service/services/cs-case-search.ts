import { BadRequestError } from '@app/shared';
import { and, eq, gte, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { type SearchCsCasesQueryDto } from '../dto/search-cs-cases.dto';
import { csCases } from '../schema/customer-service.schema';

export interface CsCaseCursor {
  createdAt: string;
  id: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EARLIEST_DAY = '2000-01-01';
const EARLIEST_CURSOR = '1999-12-31T15:00:00.000000Z';
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

function utcDay(value: string): number {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < EARLIEST_DAY || !Number.isFinite(timestamp)) {
    throw new BadRequestError('날짜는 YYYY-MM-DD로 입력해 주세요.');
  }
  if (new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new BadRequestError('유효한 날짜를 입력해 주세요.');
  }
  return timestamp;
}

export function csCaseSearchDates(query: Pick<SearchCsCasesQueryDto, 'from' | 'to' | 'cursor'>, now = new Date()) {
  if (query.cursor && (!query.from || !query.to)) {
    throw new BadRequestError('다음 쪽을 보려면 시작 날짜와 마지막 날짜가 모두 필요합니다.');
  }

  const today = new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
  const from = query.from ?? new Date(utcDay(today) - 29 * DAY_MS).toISOString().slice(0, 10);
  const to = query.to ?? today;
  const start = utcDay(from) - KST_OFFSET_MS;
  const end = utcDay(to) + DAY_MS - KST_OFFSET_MS;

  if (start >= end) throw new BadRequestError('시작 날짜는 마지막 날짜보다 늦을 수 없습니다.');

  return { from: new Date(start), toExclusive: new Date(end) };
}

export function csCaseSearchWhere(query: SearchCsCasesQueryDto, now = new Date()) {
  const dates = csCaseSearchDates(query, now);

  return and(
    gte(csCases.createdAt, dates.from),
    lt(csCases.createdAt, dates.toExclusive),
    query.createdBy ? eq(csCases.createdBy, query.createdBy) : undefined,
    query.contactReason === 'unclassified'
      ? isNull(csCases.contactReason)
      : query.contactReason
        ? eq(csCases.contactReason, query.contactReason)
        : undefined,
    query.status ? eq(csCases.status, query.status) : undefined,
  );
}

export function csCaseCreatorWhere(query: Pick<SearchCsCasesQueryDto, 'from' | 'to'>, now = new Date()) {
  const dates = csCaseSearchDates(query, now);

  return and(
    isNotNull(csCases.createdBy),
    gte(csCases.createdAt, dates.from),
    lt(csCases.createdAt, dates.toExclusive),
  );
}

export function csCaseCursorWhere(cursor: CsCaseCursor) {
  return or(
    lt(csCases.createdAt, sql`${cursor.createdAt}::timestamptz`),
    and(eq(csCases.createdAt, sql`${cursor.createdAt}::timestamptz`), lt(csCases.id, cursor.id)),
  );
}

export function csCaseCursorTime() {
  return sql<string>`to_char(${csCases.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function encodeCsCaseCursor(cursor: CsCaseCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`).toString('base64url');
}

export function decodeCsCaseCursor(value: string): CsCaseCursor {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > 256) throw new BadRequestError('커서가 올바르지 않습니다.');
  const [createdAt, id, extra] = Buffer.from(value, 'base64url').toString('utf8').split('|');

  const millisecondTime = `${createdAt.slice(0, 23)}Z`;
  const parsed = new Date(millisecondTime);
  if (
    extra !== undefined ||
    !UUID.test(id ?? '') ||
    !CURSOR_TIME.test(createdAt) ||
    createdAt < EARLIEST_CURSOR ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString() !== millisecondTime
  ) {
    throw new BadRequestError('커서가 올바르지 않습니다.');
  }

  return { createdAt, id };
}
