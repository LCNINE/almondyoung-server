import { ForbiddenException } from '@nestjs/common';
import { type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { csCases } from '../schema/customer-service.schema';
import { CsCaseSearchReader } from './cs-case-search.reader';
import { CsCaseSearchService } from './cs-case-search.service';
import { decodeCsCaseCursor, encodeCsCaseCursor } from './cs-case-search';

const caseId = 'aaaaaaaa-0000-4000-8000-000000000001';
const secondCaseId = 'aaaaaaaa-0000-4000-8000-000000000002';
const orderId = 'bbbbbbbb-0000-4000-8000-000000000001';
const secondOrderId = 'bbbbbbbb-0000-4000-8000-000000000002';
const inspectDb = drizzle(() => Promise.resolve({ rows: [] }));

function queryResult<T>(rows: T[], onWhere?: (predicate: SQL | undefined) => void) {
  const result = Object.assign(Promise.resolve(rows), {
    from: () => result,
    where: (predicate: SQL | undefined) => {
      onWhere?.(predicate);
      return result;
    },
    orderBy: () => result,
    limit: (limit: number) => Promise.resolve(rows.slice(0, limit)),
  });
  return result;
}

function fixture(
  orderLinksAvailable: boolean,
  databaseKey = 'test-tenant',
  options: { twoCases?: boolean; hasMore?: boolean; noLinks?: boolean; creators?: string[] } = {},
) {
  const caseRow = {
    id: caseId,
    createdAt: new Date(),
    cursorTime: '2026-12-28T00:00:00.123456Z',
    customerName: '테스트 고객',
    subject: '문의',
    metadata: {},
  };
  const pageRows =
    options.twoCases || options.hasMore
      ? [caseRow, { ...caseRow, id: secondCaseId, cursorTime: '2026-12-28T00:00:00.123455Z' }]
      : [caseRow];
  const links = options.noLinks
    ? []
    : [
        { sourceType: 'cs_case', sourceId: caseId, targetType: 'sales_order', targetId: orderId },
        { sourceType: 'sales_order', sourceId: secondOrderId, targetType: 'cs_case', targetId: caseId },
        { sourceType: 'cs_case', sourceId: caseId, targetType: 'sales_order', targetId: secondOrderId },
        { sourceType: 'cs_case', sourceId: caseId, targetType: 'sales_order', targetId: 'missing' },
        ...(options.twoCases
          ? [{ sourceType: 'cs_case', sourceId: secondCaseId, targetType: 'sales_order', targetId: secondOrderId }]
          : []),
      ];
  const selectRows: unknown[][] = [
    [{ value: options.twoCases || options.hasMore ? 2 : 1 }],
    pageRows,
    [{ csCaseId: caseId, labelId: 'label-1' }],
    links,
    [
      { id: orderId, displayOrderNo: '1001', channelOrderId: 'internal-1' },
      { id: secondOrderId, displayOrderNo: null, channelOrderId: 'channel-2' },
    ],
  ];
  let selectIndex = 0;
  let creatorPredicate: SQL | undefined;
  const tx = {
    select: jest.fn(() => queryResult(selectRows[selectIndex++])),
    selectDistinct: jest.fn(() =>
      queryResult(
        (options.creators ?? ['agent-1']).map((createdBy) => ({ createdBy })),
        (predicate) => (creatorPredicate = predicate),
      ),
    ),
  };
  const db = {
    currentDatabaseKey: () => databaseKey,
    run: (fn: (value: typeof tx) => Promise<unknown>) => fn(tx),
  };
  const tenant = { tenantId: () => 'test-tenant' };
  const reader = new CsCaseSearchReader(db as never);
  const service = new CsCaseSearchService(reader, db as never, tenant as never);

  return { service, tx, orderLinksAvailable, creatorWhere: () => creatorPredicate };
}

describe('CS 사례 검색 응답', () => {
  it('양방향 주문 링크를 중복 없이 묶고 없어진 주문은 빼며 총건수를 보존한다', async () => {
    const { service } = fixture(true);

    const result = await service.search({ limit: 2 }, true);

    expect(result.total).toBe(1);
    expect(result.createdByOptions).toEqual(['agent-1']);
    expect(result.data[0].labelIds).toEqual(['label-1']);
    expect(result.data[0]).not.toHaveProperty('cursorTime');
    expect(result.data[0].linkedOrders).toEqual([
      { id: orderId, orderNo: '1001' },
      { id: secondOrderId, orderNo: 'channel-2' },
    ]);
  });

  it('주문 읽기 권한이 없으면 사례만 주고 주문 테이블을 읽지 않는다', async () => {
    const { service, tx } = fixture(false);

    const result = await service.search({}, false);

    expect(result.orderLinksAvailable).toBe(false);
    expect(result.data[0].linkedOrders).toEqual([]);
    expect(tx.select).toHaveBeenCalledTimes(3);
  });

  it('두 사례의 연결 주문을 서로 섞지 않는다', async () => {
    const { service } = fixture(true, 'test-tenant', { twoCases: true });

    const result = await service.search({ limit: 2 }, true);

    expect(result.data).toHaveLength(2);
    expect(result.data[0].linkedOrders.map((order) => order.id)).toEqual([orderId, secondOrderId]);
    expect(result.data[1].linkedOrders.map((order) => order.id)).toEqual([secondOrderId]);
  });

  it('다음 커서는 보여 준 마지막 사례를 가리키고 딱 맞는 쪽에는 없다', async () => {
    const more = await fixture(false, 'test-tenant', { hasMore: true }).service.search({ limit: 1 }, false);
    const exact = await fixture(false, 'test-tenant', { hasMore: true }).service.search({ limit: 2 }, false);

    expect(more.data).toHaveLength(1);
    expect(decodeCsCaseCursor(more.nextCursor!)).toEqual({
      createdAt: '2026-12-28T00:00:00.123456Z',
      id: caseId,
    });
    expect(exact.nextCursor).toBeNull();
  });

  it('작성자와 상태를 걸어도 기간의 모든 기록자를 선택지로 돌려준다', async () => {
    const { service, creatorWhere } = fixture(false, 'test-tenant', { creators: ['agent-1', 'agent-2'] });

    const result = await service.search({ createdBy: 'agent-1', status: 'closed' }, false);
    const query = inspectDb
      .selectDistinct({ createdBy: csCases.createdBy })
      .from(csCases)
      .where(creatorWhere())
      .toSQL();

    expect(result.createdByOptions).toEqual(['agent-1', 'agent-2']);
    expect(query.sql).not.toContain('"created_by" =');
    expect(query.sql).not.toContain('"status" =');
  });

  it('연결 주문이 없는 사례는 빈 목록으로 반환한다', async () => {
    const { service } = fixture(true, 'test-tenant', { noLinks: true });

    const result = await service.search({}, true);

    expect(result.data[0].linkedOrders).toEqual([]);
  });

  it('주문 링크 읽기 전 테넌트 DB 불일치를 거절한다', async () => {
    const { service, tx } = fixture(true, 'other-tenant');

    await expect(service.search({}, true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.select).not.toHaveBeenCalled();
  });

  it('날짜 없는 다음 쪽 요청은 DB 조회 전에 거절한다', async () => {
    const { service, tx } = fixture(false);
    const cursor = encodeCsCaseCursor({
      createdAt: '2026-12-01T00:00:00.123456Z',
      id: caseId,
    });

    await expect(service.search({ cursor }, false)).rejects.toThrow();
    expect(tx.select).not.toHaveBeenCalled();
  });
});
