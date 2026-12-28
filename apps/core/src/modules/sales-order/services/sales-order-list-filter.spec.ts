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

describe('CS 기본 출고 조건', () => {
  it('보낼 것이 남고 살아 있는 상자에 송장이 없는 주문만 서버에서 고른다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });
    const tx = db as unknown as DbTx;
    const query = db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(salesOrderListWhere(tx, { unshippedOnly: true, missingWaybillOnly: true } as never))
      .toSQL();

    expect(query.sql).toContain('sellmate_waybills');
    expect(query.sql).toContain('waybills');
    expect(query.sql).toContain('shipments');
  });

  it('주문번호 검색은 정확히 같은 번호를 페이지 전체에서 먼저 정렬한다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });
    const query = db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .orderBy(
        ...(salesOrderListOrder as (...args: unknown[]) => ReturnType<typeof salesOrderListOrder>)(
          undefined,
          undefined,
          { keywordType: 'orderNo', keyword: '1234' },
        ),
      )
      .toSQL();

    expect(query.sql).toContain('case');
    expect(query.sql).toContain('display_order_no');
    expect(query.sql).toContain('created_at');
    expect(query.sql).toContain('"id"');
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

describe('개인정보 검색 조건', () => {
  const sqlFor = (keywordType: 'all' | 'phone' | 'receiver', personalKeywords: 'include' | 'exclude') => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });

    return db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(
        salesOrderListWhere(db as unknown as DbTx, { keyword: 'synthetic', keywordType }, undefined, personalKeywords),
      )
      .toSQL();
  };

  it('retains order number and product matching in all-search without personal predicates', () => {
    const query = sqlFor('all', 'exclude');

    expect(query.sql).toContain('"channel_order_id"');
    expect(query.sql).toContain('"sales_order_lines"');
    expect(query.sql).not.toContain('"customer_phone"');
    expect(query.sql).not.toContain("->>'phone'");
    expect(query.sql).not.toContain("->>'recipientName'");
    expect(query.sql).not.toContain('"customer_name"');
  });

  it.each(['phone', 'receiver'] as const)('leaves no personal predicate for excluded %s search', (keywordType) => {
    const query = sqlFor(keywordType, 'exclude');

    expect(query.sql).toContain('false');
    expect(query.sql).not.toContain('"customer_phone"');
    expect(query.sql).not.toContain('"customer_name"');
    expect(query.sql).not.toContain('"shipping_address"');
  });

  it('keeps authorized personal matching in all-search', () => {
    const query = sqlFor('all', 'include');

    expect(query.sql).toContain('"customer_phone"');
    expect(query.sql).toContain('"customer_name"');
  });
});

describe('CS 보조 검색 조건', () => {
  const queryFor = (filter: Parameters<typeof salesOrderListWhere>[1]) => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });

    return db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(salesOrderListWhere(db as unknown as DbTx, filter))
      .toSQL();
  };

  it('기본 주문번호와 보조 상품명을 주문 단위 AND로 결합한다', () => {
    const query = queryFor({
      keywordType: 'orderNo',
      keyword: 'SO-123',
      secondaryKeywordType: 'product',
      secondaryKeyword: '가방',
    });

    expect(query.sql).toContain(' and ');
    expect(query.sql).toContain('"sales_order_lines"');
    expect(query.params).toContain('%가방%');
    expect(query.params).toContain('SO-123');
  });

  it('보조만 쓰면 보조 조건을 적용하고 기본만 쓰면 기존 SQL을 유지한다', () => {
    const base = queryFor({ keywordType: 'orderNo', keyword: 'SO-123' });
    const emptySecondary = queryFor({
      keywordType: 'orderNo',
      keyword: 'SO-123',
      secondaryKeywordType: 'product',
      secondaryKeyword: '',
    });
    const secondaryOnly = queryFor({ secondaryKeywordType: 'product', secondaryKeyword: '가방' });

    expect(emptySecondary).toEqual(base);
    expect(secondaryOnly.sql).toContain('"sales_order_lines"');
    expect(secondaryOnly.params).toContain('%가방%');
  });

  it('같은 상품 기준 두 번도 각각 조건으로 적용한다', () => {
    const query = queryFor({
      keywordType: 'product',
      keyword: '가방',
      secondaryKeywordType: 'product',
      secondaryKeyword: '파랑',
    });

    expect(query.params).toContain('%가방%');
    expect(query.params).toContain('%파랑%');
    expect(query.sql.match(/from "sales_order_lines"/g)).toHaveLength(2);
  });

  it('현재 송장을 보조로 써도 무효 번호와 취소·대체 상자를 제외한다', () => {
    const query = queryFor({
      keywordType: 'orderNo',
      keyword: 'SO-123',
      secondaryKeywordType: 'trackingNo',
      secondaryKeyword: '123-456',
    });

    expect(query.sql).toContain('"sellmate_waybills"');
    expect(query.sql).toContain('"waybills"');
    expect(query.sql).toContain('"voided_at" is null');
    expect(query.params).toEqual(expect.arrayContaining(['123-456', '123456', 'canceled', 'superseded']));
  });
});

describe('결제로 주문 찾기', () => {
  it('고른 결제의 주문만 본다', () => {
    const db = drizzle(async () => ({ rows: [] }), { schema: wmsSchema });
    const query = db
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(salesOrderListWhere(db as unknown as DbTx, { walletIntentIds: ['pi_1', 'pi_2'] }))
      .toSQL();

    expect(query.params).toEqual(['pi_1', 'pi_2']);
    expect(query.sql).toMatch(/"wallet_intent_id" in \(\$1, \$2\)/);
  });
});
