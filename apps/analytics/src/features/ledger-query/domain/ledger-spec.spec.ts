import { BadRequestError } from '@app/shared';
import { assertSafeExpr, parseLedgerSpec } from './ledger-spec';

const base = {
  entity: 'customer',
  values: [{ name: 'total', expr: 'sum(amount)', label: '누적' }],
  shape: 'number',
};
const withExpr = (expr: string) => ({ ...base, values: [{ name: 'total', expr }] });
const rejects = (input: unknown) => expect(() => parseLedgerSpec(input)).toThrow(BadRequestError);

describe('parseLedgerSpec', () => {
  it('숫자형 명세를 받는다', () => {
    const spec = parseLedgerSpec({
      ...base,
      title: '끊긴 큰 고객',
      reading: [['대상', '고객']],
      caveats: ['취소는 빠지지 않았다'],
      values: [
        { name: 'total', expr: 'sum(amount)' },
        { name: 'recent', expr: "coalesce(sum(amount) filter (where ordered_on > {today} - interval '6 months'), 0)" },
      ],
      filter: 'total >= 1000000',
      measures: [{ name: 'gone', expr: 'count(*) filter (where recent = 0)', label: '끊긴 고객', unit: '명' }],
      focus: 'recent = 0',
      grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }] },
    });
    expect(spec.values).toHaveLength(2);
  });

  it('묶음형 명세를 받는다', () => {
    const spec = parseLedgerSpec({
      ...base,
      shape: 'bars',
      per_period: { unit: 'month', values: [{ name: 'amt', expr: 'sum(amount)' }], windows: [{ name: 'first_t', expr: 'min(t) over (partition by id)' }] },
      values: [{ name: 'total', expr: 'sum(amt)' }],
      rank: [{ name: 'rk', expr: 'row_number() over (order by total desc)' }],
      rank_filter: 'rk <= 50',
      bins: { on: 'total', edges: [100000, 1000000] },
      product_pattern: "니치반|유키반's",
      trend: { value: 'customers' },
    });
    expect(spec.bins?.edges).toEqual([100000, 1000000]);
  });

  it('낱말 경계를 지킨다 — selection 은 select 가 아니다', () => {
    expect(() => parseLedgerSpec(withExpr("sum(amount) filter (where product_name ~* 'selection|fromage|within')"))).not.toThrow();
  });

  it.each([
    ['쿼리 낱말(하위 쿼리)', '(select count(*) from fact_customer_orders)'],
    ['대문자 쿼리 낱말', '(SELECT 1)'],
    ['세미콜론', 'sum(amount); drop table x'],
    ['줄 주석', 'sum(amount) -- x'],
    ['블록 주석', 'SUM(amount) /* x */'],
    ['달러 따옴표', 'sum(amount) || $$x$$'],
    ['이름 붙은 달러 따옴표', 'sum(amount) || $q$x$q$'],
    ['역슬래시', "sum(amount) || E'\\x41'"],
    ['시스템 함수', 'pg_sleep(20)'],
    ['설정 함수', "set_config('role','postgres',true)"],
    ['설정 읽기', "current_setting('server_version')"],
    ['XML 로 쿼리 돌리기', "query_to_xml('x', true, true, '')"],
    ['큰 객체 함수', 'lo_import(1)'],
    ['시스템 카탈로그', 'information_schema.tables is null'],
    ['union', 'sum(amount) union all 1'],
    ['table 로 쓴 하위 쿼리', '(table fact_customer_orders) is not null'],
    ['join', 'sum(amount) join x'],
    ['다른 자리표시', 'sum(amount) filter (where ordered_on > {yesterday})'],
    ['빈 식', ''],
  ])('식에 %s 가 있으면 거절한다', (_name, expr) => rejects(withExpr(expr)));

  it('너무 긴 식은 거절한다', () => rejects(withExpr(`sum(amount) ${'+ 1 '.repeat(600)}`)));

  it('값이 아닌 칸의 식도 검사한다', () => {
    for (const field of ['lines_where', 'filter', 'rank_filter', 'focus', 'group_by']) {
      rejects({ ...base, [field]: '(select 1) is not null' });
    }
    rejects({ ...base, grid: { sort: 'total desc; drop table x' } });
    rejects({ ...base, shape: 'bars', bins: { on: '(select 1)', edges: [1] } });
  });

  it('이름 모양을 지킨다', () => {
    rejects({ ...base, values: [{ name: 'total; drop', expr: 'sum(amount)' }] });
    rejects({ ...base, values: [{ name: 'Total', expr: 'sum(amount)' }] });
    rejects({ ...base, values: [{ name: 'id', expr: 'sum(amount)' }] });
    rejects({ ...base, derived: [{ name: 'bin', expr: 'total * 2' }] });
    rejects({ ...base, grid: { columns: [{ name: 'total desc' }] } });
  });

  it('기간별 값의 이름도 예약 이름·겹침을 지킨다', () => {
    rejects({ ...base, per_period: { unit: 'month', values: [{ name: 't', expr: 'sum(amount)' }] } });
    rejects({ ...base, per_period: { unit: 'month', values: [{ name: 'amt', expr: 'sum(amount)' }], windows: [{ name: 'amt', expr: 'sum(amt) over ()' }] } });
  });

  it('이름이 겹치면 거절한다', () => {
    rejects({ ...base, derived: [{ name: 'total', expr: 'total * 2' }] });
  });

  it('대상은 고객뿐이다', () => rejects({ ...base, entity: 'product' }));

  it('묶음 규칙을 지킨다', () => {
    rejects({ ...base, shape: 'bars' });
    rejects({ ...base, shape: 'bars', bins: { on: 'total', edges: [1] }, group_by: "to_char(first_on, 'YYYY')" });
    rejects({ ...base, shape: 'bars', bins: { on: 'total', edges: [] } });
    rejects({ ...base, shape: 'bars', bins: { on: 'total', edges: [5, 1] } });
  });

  it('값이 하나도 없거나 모르는 필드가 있으면 거절한다', () => {
    rejects({ ...base, values: [] });
    rejects({ ...base, source: 'fact_customer_orders' });
    rejects({ ...base, per_period: { unit: 'hour', values: [{ name: 'amt', expr: 'sum(amount)' }] } });
  });

  it('상품 패턴은 길이만 본다 — 따옴표·세미콜론은 글자다', () => {
    expect(() => parseLedgerSpec({ ...base, product_pattern: "a';--" })).not.toThrow();
    rejects({ ...base, product_pattern: '' });
    rejects({ ...base, product_pattern: 'x'.repeat(201) });
  });

  it('어느 칸이 왜 틀렸는지 알려 준다', () => {
    expect(() => parseLedgerSpec({ ...base, filter: 'total > (select 1)' })).toThrow(/filter/);
  });
});

describe('assertSafeExpr', () => {
  it('평범한 집계·창 식은 통과한다', () => {
    for (const expr of [
      'count(distinct order_key)',
      "coalesce(sum(amount) filter (where is_match and ordered_on >= {today} - 90), 0)",
      'sum(amt) over (partition by id order by t range between interval \'2 months\' preceding and current row)',
      'round(100.0 * recent3 / nullif(peak3, 0))',
      "case when total < 100000 then '소액' else '고액' end",
      'max(ordered_on) - min(ordered_on)',
      "extract(year from min(ordered_on))",
      'count(*) filter (where channel is distinct from \'mall\')',
      'percentile_cont(0.5) within group (order by amount)',
    ]) {
      expect(() => assertSafeExpr(expr, 'values')).not.toThrow();
    }
  });
});
