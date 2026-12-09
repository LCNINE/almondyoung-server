import { drizzle } from 'drizzle-orm/pg-proxy';
import { wmsSchema, wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { salesOrderListOrder, salesOrderListWhere } from './sales-order-list-filter';

describe('송장 출력 조건의 주문 id', () => {
  it('수만 건이어도 조건과 정렬에 바인드 값 하나씩만 싣는다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });
    // 조건 함수는 trx 로 서브쿼리만 만든다 — SQL 문자열을 보려고 프록시 db 를 그 자리에 쓴다
    const tx = db as unknown as DbTx;
    const ids = Array.from({ length: 40_000 }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
    const filter = { preparationWarehouseId: ids[0], preparationRow: 'all' as const };
    const query = db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(salesOrderListWhere(tx, filter, ids))
      .orderBy(...salesOrderListOrder(undefined, ids))
      .toSQL();

    expect(query.params).toEqual([`{${ids.join(',')}}`, `{${ids.join(',')}}`]);
    expect(query.sql).toContain('= any($1::uuid[])');
    expect(query.sql).toContain('array_position($2::uuid[]');
  });

  it('조건을 풀지 않고 부르면 거절한다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });

    expect(() =>
      salesOrderListWhere(db as unknown as DbTx, { preparationWarehouseId: 'w', preparationRow: 'ready' }),
    ).toThrow('preparation filter needs resolved sales order ids');
  });
});

describe('직배송 구분', () => {
  const whereSql = (directAwaitingInvoice?: boolean) => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });

    return db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(salesOrderListWhere(db as unknown as DbTx, { typeGroup: 'direct', directAwaitingInvoice }))
      .toSQL();
  };

  it('송장 미입력만이면 발송 전 입점사 상자만 본다', () => {
    const query = whereSql(true);
    expect(query.params).toEqual(['draft', 'planned']);
    expect(query.sql).toMatch(/"status" in \(\$1, \$2\)/);
  });

  it('아니면 취소·대체된 상자만 뺀다', () => {
    const query = whereSql();
    expect(query.params).toEqual(['canceled', 'superseded']);
    expect(query.sql).toMatch(/"status" not in \(\$1, \$2\)/);
  });
});

describe('현재 송장번호 검색 조건', () => {
  it('셀메이트와 WMS의 유효한 송장만 정확히 비교한다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });
    const query = db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(
        salesOrderListWhere(db as unknown as DbTx, {
          keywordType: 'trackingNo',
          keyword: '123-456',
        }),
      )
      .toSQL();

    expect(query.params).toEqual([
      '123-456',
      '123456',
      '123-456',
      '123456',
      'voided',
      'failed',
      'abandoned',
      'canceled',
      'superseded',
    ]);
    expect(query.sql).toContain('"sellmate_waybills"');
    expect(query.sql).toContain('"waybills"');
    expect(query.sql).toContain('"voided_at" is null');
    expect(query.sql).not.toContain(' ilike ');
  });
});
