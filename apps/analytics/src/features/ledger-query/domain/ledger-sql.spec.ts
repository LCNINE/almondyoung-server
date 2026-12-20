import { compileLedgerList, compileLedgerQuery } from './ledger-sql';
import { parseLedgerSpec } from './ledger-spec';

const spec = (over: Record<string, unknown> = {}) =>
  parseLedgerSpec({ entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number', ...over });
const options = { today: '2026-12-20', zoom: 'm' as const, bin: null, limit: 300 };

describe('compileLedgerQuery', () => {
  it('한 문장이고 뷰 하나만 읽는다', () => {
    const { text } = compileLedgerQuery(spec(), options);
    expect(text).not.toContain(';');
    expect(text.match(/\bfrom ledger_lines_v\b/g)).toHaveLength(1);
  });

  it('상품 패턴은 글에 섞이지 않고 변수로 간다', () => {
    const { text, params } = compileLedgerQuery(spec({ product_pattern: "a'b", product_exclude: 'c;d' }), options);
    expect(text).not.toContain("a'b");
    expect(text).not.toContain('c;d');
    expect(params).toEqual(expect.arrayContaining(["a'b", 'c;d']));
  });

  it('오늘 자리표시는 날짜 변수로 바뀐다', () => {
    const { text, params } = compileLedgerQuery(spec({ filter: "total > 0 and {today} - interval '1 day' is not null" }), options);
    expect(text).not.toContain('{today}');
    expect(params).toContain('2026-12-20');
    expect(text).toMatch(/\$\d+::date - interval '1 day'/);
  });

  it('오늘을 쓰지 않는 명세에는 날짜 변수를 넘기지 않는다 — 안 쓰이는 변수는 DB 가 타입을 못 정한다', () => {
    const { text, params } = compileLedgerQuery(spec(), options);
    expect(params).not.toContain('2026-12-20');
    expect(text.match(/\$\d+/g)?.length).toBe(params.length);
  });

  it('기간별 값이 없으면 기간 단계가 없다', () => {
    expect(compileLedgerQuery(spec(), options).text).not.toMatch(/\bp0 as\b/);
    const withPeriod = spec({ per_period: { unit: 'month', values: [{ name: 'amt', expr: 'sum(amount)' }] }, values: [{ name: 'total', expr: 'sum(amt)' }] });
    expect(compileLedgerQuery(withPeriod, options).text).toMatch(/\bp0 as\b/);
  });

  it('고른 묶음과 줄 수 한도는 변수로 간다', () => {
    const bars = spec({ shape: 'bars', bins: { on: 'total', edges: [100, 200] } });
    const { params } = compileLedgerQuery(bars, { ...options, bin: 2, limit: 7 });
    expect(params).toEqual(expect.arrayContaining([2, 7]));
    const grouped = spec({ shape: 'bars', values: [{ name: 'first_on', expr: 'min(ordered_on)' }], group_by: "to_char(first_on, 'YYYY')" });
    expect(compileLedgerQuery(grouped, { ...options, bin: '2024' }).params).toContain('2024');
  });

  it('묶음 답은 200개에서 끊는다', () => {
    const grouped = spec({ shape: 'bars', group_by: 'id' });
    expect(compileLedgerQuery(grouped, options).text).toMatch(/group by bin order by bin limit 200/);
  });

  it('줄 원본 이름은 식별자 모양만 받는다', () => {
    expect(() => compileLedgerQuery(spec(), { ...options, source: 'x; drop table y' })).toThrow();
    expect(compileLedgerQuery(spec(), { ...options, source: 'ledger_lines_itest_ab12' }).text).toContain('from ledger_lines_itest_ab12');
  });
});

describe('compileLedgerList', () => {
  it('근거 고객의 키와 왼쪽 값 칸을 고른다', () => {
    const { text, params } = compileLedgerList(spec({ grid: { sort: 'total desc', columns: [{ name: 'total' }] } }), { today: '2026-12-20', bin: null, limit: 100000 });
    expect(text).not.toContain(';');
    expect(text).toMatch(/select json_build_array\(id, total\) as row\b/);
    expect(params).toContain(100000);
  });
});
