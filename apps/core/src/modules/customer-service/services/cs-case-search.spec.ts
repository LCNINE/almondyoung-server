import { drizzle } from 'drizzle-orm/pg-proxy';
import { BadRequestError } from '@app/shared';
import { csCases } from '../schema/customer-service.schema';
import { and } from 'drizzle-orm';
import {
  csCaseCursorWhere,
  csCaseCursorTime,
  csCaseCreatorWhere,
  csCaseSearchDates,
  csCaseSearchWhere,
  decodeCsCaseCursor,
  encodeCsCaseCursor,
} from './cs-case-search';

const db = drizzle(() => Promise.resolve({ rows: [] }));

describe('CS 사례 전체 검색', () => {
  it('기간, 작성자, 미분류 유형, 상태를 같은 조건으로 찾는다', () => {
    const where = csCaseSearchWhere({
      from: '2026-12-01',
      to: '2026-12-02',
      createdBy: 'aaaaaaaa-0000-4000-8000-000000000001',
      contactReason: 'unclassified',
      status: 'pending',
    });
    const query = db.select({ id: csCases.id }).from(csCases).where(where).toSQL();

    expect(query.sql).toContain('"created_at"');
    expect(query.sql).toContain('"created_by"');
    expect(query.sql).toContain('"contact_reason" is null');
    expect(query.sql).toContain('"status"');
    expect(query.params).toContain('2026-11-30T15:00:00.000Z');
    expect(query.params).toContain('2026-12-02T15:00:00.000Z');
  });

  it('같은 시각의 다음 쪽도 ID로 잇는다', () => {
    const value = { createdAt: '2026-12-01T00:00:00.123456Z', id: 'aaaaaaaa-0000-4000-8000-000000000001' };
    const query = db
      .select({ id: csCases.id })
      .from(csCases)
      .where(and(csCaseSearchWhere({ from: '2026-12-01', to: '2026-12-01' }), csCaseCursorWhere(value)))
      .toSQL();

    expect(decodeCsCaseCursor(encodeCsCaseCursor(value))).toEqual(value);
    expect(query.sql).toContain('"created_at" <');
    expect(query.sql).toContain('"id" <');
  });

  it('커서 시각을 DB 시간대와 무관한 UTC 마이크로초로 읽는다', () => {
    const query = db.select({ cursorTime: csCaseCursorTime() }).from(csCases).toSQL();

    expect(query.sql).toContain("AT TIME ZONE 'UTC'");
    expect(query.sql).toContain('YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  });

  it('허용한 첫 한국 날짜의 자정 커서부터 받는다', () => {
    const id = 'aaaaaaaa-0000-4000-8000-000000000001';
    const first = { createdAt: '1999-12-31T15:00:00.000000Z', id };
    const beforeFirst = { createdAt: '1999-12-31T14:59:59.999999Z', id };

    expect(decodeCsCaseCursor(encodeCsCaseCursor(first))).toEqual(first);
    expect(() => decodeCsCaseCursor(encodeCsCaseCursor(beforeFirst))).toThrow(BadRequestError);
  });

  it('기본 기간은 한국 시간 오늘까지 30일이다', () => {
    expect(csCaseSearchDates({}, new Date('2026-12-28T14:59:59.000Z'))).toEqual({
      from: new Date('2026-11-28T15:00:00.000Z'),
      toExclusive: new Date('2026-12-28T15:00:00.000Z'),
    });
  });

  it('기록자 선택지는 상태와 유형과 무관하게 기간만 사용한다', () => {
    const query = db
      .selectDistinct({ createdBy: csCases.createdBy })
      .from(csCases)
      .where(csCaseCreatorWhere({ from: '2026-12-01', to: '2026-12-02' }))
      .toSQL();

    expect(query.sql).toContain('"created_by" is not null');
    expect(query.sql).not.toContain('"status" =');
    expect(query.sql).not.toContain('"contact_reason"');
    expect(query.params).toEqual(['2026-11-30T15:00:00.000Z', '2026-12-02T15:00:00.000Z']);
  });

  it('날짜와 커서가 잘못되면 조회하지 않는다', () => {
    expect(() => csCaseSearchDates({ from: '2026-02-30' })).toThrow(BadRequestError);
    expect(() => csCaseSearchDates({ from: '2026-12-30', to: '2026-12-01' })).toThrow(BadRequestError);
    expect(() => decodeCsCaseCursor('incorrect')).toThrow(BadRequestError);
    for (const date of ['0000-01-01', '0001-01-01']) {
      expect(() => csCaseSearchDates({ from: date, to: '2026-12-01' })).toThrow(BadRequestError);
      expect(() => csCaseSearchDates({ from: '2026-01-01', to: date })).toThrow(BadRequestError);
    }
    for (const createdAt of [
      '2026-02-30T00:00:00.123456Z',
      '2026-04-31T00:00:00.123456Z',
      '2026-12-01T00:00:00.123456+99',
      '0000-01-01T00:00:00.123456Z',
      '0001-01-01T00:00:00.123456Z',
    ]) {
      expect(() =>
        decodeCsCaseCursor(encodeCsCaseCursor({ createdAt, id: 'aaaaaaaa-0000-4000-8000-000000000001' })),
      ).toThrow(BadRequestError);
    }
  });

  it('다음 쪽 요청에는 시작과 마지막 날짜가 모두 있어야 한다', () => {
    const cursor = encodeCsCaseCursor({
      createdAt: '2026-12-01T00:00:00.123456Z',
      id: 'aaaaaaaa-0000-4000-8000-000000000001',
    });

    expect(() => csCaseSearchWhere({ cursor })).toThrow(BadRequestError);
    expect(() => csCaseSearchWhere({ cursor, from: '2026-12-01' })).toThrow(BadRequestError);
    expect(() => csCaseSearchWhere({ cursor, to: '2026-12-01' })).toThrow(BadRequestError);
    expect(() => csCaseSearchWhere({ cursor, from: '2026-12-01', to: '2026-12-01' })).not.toThrow();
  });
});
