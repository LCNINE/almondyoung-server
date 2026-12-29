import { Type, type ArgumentMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { BadRequestError, NotFoundError } from '@app/shared';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { CreateSalesOrderExportDto } from './sales-order-export.dto';
import { SalesOrderExportManager } from './sales-order-export.manager';
import { SalesOrderExportReader } from './sales-order-export.reader';
import { storedExportFilter } from './sales-order-export.types';

type Query = { sql: string; params: unknown[] };
type Answer = (query: Query) => unknown[][];

const OWNER = '11111111-1111-4111-8111-111111111111';
const EXPORT_ID = '22222222-2222-4222-8222-222222222222';
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function withProvider<T>(provider: Type<T>, answer: Answer, fn: (target: T, queries: Query[]) => Promise<void>) {
  const queries: Query[] = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });

    return { rows: answer({ sql, params }) };
  });
  const module = await Test.createTestingModule({ providers: [provider] })
    .useMocker(() => ({ run: (run: (tx: typeof db) => Promise<unknown>) => run(db) }))
    .compile();

  try {
    await fn(module.get(provider), queries);
  } finally {
    await module.close();
  }
}

const answerOrders =
  (count: number): Answer =>
  ({ sql }) => {
    if (sql.startsWith('select')) {
      return Array.from({ length: count }, (_, i) => [idOf(i + 1)]);
    }

    return sql.startsWith('insert') ? [[EXPORT_ID, count]] : [];
  };

describe('SalesOrderExportManager.create', () => {
  it('20,000주문을 넘으면 거절하고 아무것도 쓰지 않는다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(20_001), async (manager, queries) => {
      await expect(manager.create({ scope: 'filter', filter: {} }, OWNER)).rejects.toThrow(BadRequestError);
      expect(queries).toHaveLength(1);
      expect(queries[0].params).toContain(20_001);
    });
  });

  it('20,000주문까지는 만든다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(20_000), async (manager) => {
      await expect(manager.create({ scope: 'filter', filter: {} }, OWNER)).resolves.toEqual({
        id: EXPORT_ID,
        orderCount: 20_000,
        pageSize: 500,
      });
    });
  });

  it('대상이 없으면 거절한다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(0), async (manager) => {
      await expect(manager.create({ scope: 'selected', salesOrderIds: [idOf(1)] }, OWNER)).rejects.toThrow(
        BadRequestError,
      );
    });
  });

  it('목록과 같은 조건·정렬로 찾고, 검색어 값은 작업 행에 남기지 않는다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(2), async (manager, queries) => {
      await manager.create(
        { scope: 'filter', filter: { channel: 'naver', keyword: '010-1234-5678', keywordType: 'phone' } },
        OWNER,
        undefined,
        'include',
      );

      const [select, cleanup, insert] = queries;

      expect(select.params).toEqual(expect.arrayContaining(['naver', '%010-1234-5678%']));
      expect(select.sql).toContain('order by "sales_orders"."created_at" desc, "sales_orders"."id" desc');
      expect(cleanup.sql).toContain('delete from "sales_order_exports" where "sales_order_exports"."created_at" <');
      expect(insert.sql).toContain('insert into "sales_order_exports"');
      expect(JSON.stringify(insert.params)).not.toContain('1234');
      expect(JSON.stringify(insert.params)).toContain('keywordType');
      expect(insert.params).toEqual(expect.arrayContaining([OWNER, `{"${idOf(1)}","${idOf(2)}"}`]));
    });
  });

  it('권한 범위를 넘기지 않은 개인 검색은 기본값에서 SQL 조건을 닫는다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(1), async (manager, queries) => {
      await manager.create({ scope: 'filter', filter: { keyword: 'synthetic-secret', keywordType: 'phone' } }, OWNER);

      expect(queries[0].sql).toContain('false');
      expect(queries[0].sql).not.toContain('"customer_phone"');
      expect(queries[0].params).not.toContain('%synthetic-secret%');
    });
  });
});

describe('SalesOrderExportManager 정렬', () => {
  it('오래된 순으로 고르면 목록처럼 오래된 주문부터 고정한다', async () => {
    await withProvider(SalesOrderExportManager, answerOrders(1), async (manager, queries) => {
      await manager.create({ scope: 'filter', filter: { sort: 'oldest' } }, OWNER);

      expect(queries[0].sql).toContain('order by "sales_orders"."created_at" asc, "sales_orders"."id" asc');
    });
  });
});

describe('storedExportFilter', () => {
  it('판매처와 입력 차수를 남긴다', () => {
    expect(storedExportFilter({ manualVendorId: idOf(1), manualInputBatchId: idOf(2) })).toEqual({
      manualVendorId: idOf(1),
      manualInputBatchId: idOf(2),
    });
  });

  it('검색어가 없으면 keywordType 도 남기지 않는다', () => {
    expect(storedExportFilter({ status: 'confirmed', keyword: ' ', keywordType: 'receiver' })).toEqual({
      status: 'confirmed',
    });
  });

  it('검색 대상을 안 고른 검색은 all 로 남긴다', () => {
    expect(storedExportFilter({ keyword: '홍길동' })).toEqual({ keywordType: 'all' });
  });
});

describe('작업 소유자', () => {
  it('남의 작업을 내려받기 완료로 바꾸지 못한다', async () => {
    await withProvider(
      SalesOrderExportManager,
      () => [],
      async (manager, queries) => {
        await expect(manager.markDownloaded(EXPORT_ID, OWNER)).rejects.toThrow(NotFoundError);
        expect(queries[0].sql).toContain('"sales_order_exports"."requested_by" = ');
        expect(queries[0].params).toEqual(expect.arrayContaining([EXPORT_ID, OWNER]));
      },
    );
  });

  it('남의 작업의 줄을 읽지 못한다', async () => {
    await withProvider(
      SalesOrderExportReader,
      () => [],
      async (reader, queries) => {
        await expect(reader.rows(EXPORT_ID, OWNER, 1)).rejects.toThrow(NotFoundError);
        expect(queries).toHaveLength(1);
        expect(queries[0].params).toEqual(expect.arrayContaining([EXPORT_ID, OWNER]));
      },
    );
  });

  it('내 작업만 목록에 싣는다', async () => {
    await withProvider(
      SalesOrderExportReader,
      () => [],
      async (reader, queries) => {
        await expect(reader.listMine(OWNER)).resolves.toEqual([]);
        expect(queries[0].params).toEqual([OWNER, 20]);
        expect(queries[0].sql).not.toContain('sales_order_ids');
      },
    );
  });
});

describe('SalesOrderExportReader.rows 쪽 나누기', () => {
  const answer: Answer = ({ sql }) => {
    if (sql.includes('select "order_count"')) {
      return [[1001, null]];
    }

    if (sql.includes('"sales_order_ids"[')) {
      return [[[idOf(2), idOf(1)]]];
    }

    if (sql.includes('from "sales_orders" where')) {
      return [1, 2].map((n) => [
        idOf(n),
        '2026-12-01T00:00:00.000Z',
        'medusa',
        `order_${n}`,
        n === 2 ? '3900' : null,
        'confirmed',
        '주문자',
        '010-0000-0000',
        '받는이',
        '',
        '01234',
        '서울',
        '101호',
        '공동현관 1234#',
        3000,
        2500,
        null,
      ]);
    }

    if (sql.includes('from "sales_order_lines"')) {
      return [1, 2].map((n) => [idOf(n + 10), idOf(n), `상품${n}`, idOf(n + 20), n, 1000, 1000 * n]);
    }

    if (sql.includes('from "fulfillment_orders"')) {
      return [
        [idOf(12), 'T1', 'HANJIN'],
        [idOf(12), 'T2', 'HANJIN'],
      ];
    }

    return [];
  };

  it('500주문씩 자르고, 고정된 순서로 줄을 낸다', async () => {
    await withProvider(SalesOrderExportReader, answer, async (reader, queries) => {
      const result = await reader.rows(EXPORT_ID, OWNER, 2);
      const slice = queries.find((query) => query.sql.includes('"sales_order_ids"['));

      expect(slice?.params.slice(0, 2)).toEqual([501, 1000]);
      expect(result).toMatchObject({ page: 2, totalPages: 3 });
      expect(result.rows.map((row) => row.salesOrderId)).toEqual([idOf(2), idOf(1)]);
      expect(result.rows[0]).toMatchObject({
        salesOrderLineId: idOf(12),
        orderNo: '3900',
        phone: '010-0000-0000',
        trackingNos: 'T1, T2',
        carrier: 'HANJIN',
      });
      expect(result.rows[1]).toMatchObject({ orderNo: 'order_1', trackingNos: '', carrier: '' });
    });
  });

  it('출입 비밀번호는 싣지 않는다', async () => {
    await withProvider(SalesOrderExportReader, answer, async (reader, queries) => {
      const result = await reader.rows(EXPORT_ID, OWNER, 1);

      expect(JSON.stringify(result.rows)).not.toContain('1234#');
      expect(queries.map((query) => query.sql).join('\n')).not.toMatch(/entrance_password|personalCustomsCode/);
    });
  });

  it('없는 쪽은 거절한다', async () => {
    await withProvider(SalesOrderExportReader, answer, async (reader) => {
      await expect(reader.rows(EXPORT_ID, OWNER, 4)).rejects.toThrow(BadRequestError);
    });
  });
});

describe('CreateSalesOrderExportDto', () => {
  const pipe = createGlobalValidationPipe();
  const metadata: ArgumentMetadata = { type: 'body', metatype: CreateSalesOrderExportDto };
  const ids = (count: number) => Array.from({ length: count }, (_, i) => idOf(i + 1));

  it.each([
    [{ scope: 'selected', salesOrderIds: ids(100) }],
    [{ scope: 'filter', filter: {} }],
    [{ scope: 'filter', filter: { startDate: '2026-11-01', channels: ['naver'], excludeTerminal: true } }],
  ])('%j 를 받는다', async (body) => {
    await expect(pipe.transform(body, metadata)).resolves.toMatchObject(body);
  });

  it('CS 전용 조건은 엑셀 필터로 열지 않는다', async () => {
    const dto: unknown = await pipe.transform(
      {
        scope: 'filter',
        filter: { unshippedOnly: true, missingWaybillOnly: true, csExactOrderNoFirst: true },
      },
      metadata,
    );

    expect(dto).toEqual({ scope: 'filter', filter: {} });
  });

  it.each([
    [{ scope: 'selected' }],
    [{ scope: 'selected', salesOrderIds: [] }],
    [{ scope: 'selected', salesOrderIds: ids(101) }],
    [{ scope: 'filter' }],
    [{ scope: 'filter', filter: { status: 'nope' } }],
    [{ scope: 'other' }],
  ])('%j 를 거절한다', async (body) => {
    await expect(pipe.transform(body, metadata)).rejects.toThrow();
  });

  it('필터의 쪽 조건은 버린다', async () => {
    const dto: unknown = await pipe.transform({ scope: 'filter', filter: { limit: 5, offset: 10 } }, metadata);

    expect(dto).toEqual({ scope: 'filter', filter: {} });
  });
});
