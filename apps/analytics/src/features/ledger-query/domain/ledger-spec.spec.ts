import { BadRequestError } from '@app/shared';
import { FRAME_NAMES } from './ledger-expr';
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
    // 아래는 금지 낱말 목록으로는 못 막던 것들 — 허용 목록·따옴표·괄호 짝으로 막는다.
    ['유니코드 이스케이프로 쓴 함수 이름', `U&"p!0067_sleep" uescape '!'(9)`],
    ['유니코드 이스케이프로 쓴 설정 함수', `U&"!0073et_config" uescape '!'('work_mem','1GB',false)`],
    ['따옴표 붙인 식별자', '"select"'],
    ['허용 밖 함수(메모리)', "max(repeat('x', 100000))"],
    ['허용 밖 함수(집합 생성)', 'generate_series(1, 100000000)'],
    ['허용 밖 함수(서버 정보)', 'version()'],
    ['허용 밖 함수(표 찾기)', "to_regclass('fact_customer_orders') is null"],
    ['큰 값을 모으는 집계', 'array_agg(product_name)'],
    ['글자를 이어 모으는 집계', "string_agg(product_name, ',')"],
    ['표 이름으로의 형 변환', "'fact_customer_orders'::regclass is null"],
    ['점 붙은 이름', 'sum(l.amount)'],
    ['모르는 이름', 'sum(amount) + secret_column'],
    ['틀 안의 표 이름', 'count(l)'],
    ['닫는 괄호로 칸을 벗어남', 'amount) + (1'],
    ['짝 없는 따옴표', "sum(amount) || 'x"],
    ['글자 앞머리가 붙은 따옴표', "sum(amount) || E'x'"],
    // 단마다 겹치면 값 하나가 몇 배씩 커지는 것 — 값 하나의 크기는 시간 제한도 견적도 못 막는다.
    ['글자를 부풀리는 바꾸기', "max(replace(product_name, 'a', 'aaaaaaaa'))"],
    ['글자 이어 붙이기', 'max(product_name) || max(product_name)'],
    ['괄호 안의 묶음 값', 'count(distinct (customer_key, customer_key))'],
    ['이름 붙인 묶음 값', 'max(row(amount, amount)::text)'],
    ['칸 전체가 묶음 값', 'sum(amount), sum(amount)'],
    ['값을 담은 배열', 'max(array[product_name, product_name]::text)'],
  ])('식에 %s 가 있으면 거절한다', (_name, expr) => rejects(withExpr(expr)));

  it('앞 단의 값을 겹쳐 담는 derived 는 거절한다', () => {
    for (const expr of ['(total, total)', 'array[total, total]', '(total, total)::text', 'case when true then (total, total) end']) {
      rejects({ ...base, derived: [{ name: 'twice', expr }] });
    }
  });

  it.each([
    ['함수의 인자', 'coalesce(sum(amount), 0)'],
    ['in 목록', "count(*) filter (where channel in ('market', 'legacy-mall'))"],
    ['창의 묶기·차례 목록', 'min(t) over (partition by id, bin order by t, id)'],
    ['자릿수', 'sum(amount)::numeric(12, 2)'],
    ['글자만 든 배열', "count(*) filter (where product_name ilike any(array['%니%', '%유%']))"],
    ['정규식 안의 세로줄', "count(*) filter (where product_name ~* 'a|b')"],
  ])('쉼표·대괄호라도 %s 은 받는다', (_name, expr) => expect(() => parseLedgerSpec(withExpr(expr))).not.toThrow());

  it('짝 안 맞는 따옴표 둘로 칸 사이를 이어 붙일 수 없다', () => {
    rejects({
      ...base,
      shape: 'bars',
      group_by: "id)::text as bin from f1, pg_roles r where ('",
      rank_filter: "' <> '' or true",
    });
  });

  it('문자열 안의 낱말은 식의 낱말이 아니다', () => {
    expect(() => parseLedgerSpec(withExpr("count(*) filter (where product_name ~* 'gift set|select|table; -- x')"))).not.toThrow();
  });

  it('식은 그 명세가 정의한 이름과 뷰의 칸만 쓸 수 있다', () => {
    expect(() =>
      parseLedgerSpec({
        ...base,
        per_period: { unit: 'month', values: [{ name: 'amt', expr: 'sum(amount)' }], windows: [{ name: 'first_t', expr: 'min(t) over (partition by id)' }] },
        values: [{ name: 'total', expr: 'sum(amt) filter (where t >= first_t)' }],
        derived: [{ name: 'half', expr: 'total / 2' }],
        rank: [{ name: 'rk', expr: 'row_number() over (order by half desc)' }],
        rank_filter: 'rk <= 10',
        measures: [{ name: 'n', expr: 'count(*)' }],
        grid: { sort: 'half desc, id', columns: [{ name: 'half' }] },
      }),
    ).not.toThrow();
    rejects({ ...base, grid: { columns: [{ name: 'rolname' }] } });
  });

  it('틀이 쓰는 이름은 값 이름으로 못 쓴다', () => {
    for (const reserved of ['l', 'e', 'f', 'ev', 'top', 'p', 'x']) rejects({ ...base, values: [{ name: reserved, expr: 'sum(amount)' }] });
  });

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
    const names = new Set<string>([...FRAME_NAMES, 'total', 'recent3', 'peak3', 'amt', 'first_on', 'last_on', 'orders', 'cum', 'grand', 'rk', 'cnt', 'tape_recent']);
    for (const expr of [
      "to_char(first_on, 'YYYY')",
      'row_number() over (order by total desc)',
      'total >= 1000000 and tape_recent = 0',
      "last_on < {today} - 60 and last_on >= {today} - interval '6 months'",
      'round((last_on - first_on)::numeric / nullif(orders - 1, 0), 1)',
      'cum - total < 0.8 * grand',
      'rk <= ceil(cnt * 0.1)',
      "count(distinct order_key) filter (where is_match and channel in ('market', 'mall'))",
      'coalesce(sum(amt) filter (where t > {today} - interval \'3 months\'), 0)',
      "max(ordered_on) filter (where product_name ilike '%테이프%' and not first_in_order_product)",
      'avg(order_amount) filter (where first_in_order_product)',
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
      expect(() => assertSafeExpr(expr, 'values', names)).not.toThrow();
    }
  });
});
