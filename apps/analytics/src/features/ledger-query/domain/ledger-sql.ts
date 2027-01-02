import type { LedgerNamed, LedgerSpec } from './ledger-spec';

/**
 * 명단 쿼리는 줄마다 `row json` = [고객 키, 왼쪽 값 칸…] — 큰 수가 문자열로 바뀌지 않게 JSON 으로 받는다.
 * 명세 → 쿼리 하나. 결과는 한 줄·한 칸(`result json`): `{ answer, total, rows, cells, trend }`.
 *
 * 식(expr)은 `parseLedgerSpec` 을 지난 것만 받는다 — 여기서는 다시 검사하지 않고 정해진 자리에 끼운다.
 * 밖에서 온 «값»(상품 패턴·오늘·고른 묶음·줄 수 한도)은 전부 바인드 변수로 간다.
 *
 * 단계(CTE 이름 고정): l(줄) → [p0 → p](기간별) → e(고객별 값) → d0..(파생) → f0(거르기) → f1(순위)
 *   → f(순위로 거르기 + 묶음) → ev(근거 고객) → top(근거 중 위 N)
 */
export type LedgerZoom = 'y' | 'q' | 'm';

export type LedgerRunOptions = {
  today: string;
  zoom: LedgerZoom;
  bin: number | string | null;
  limit: number;
  /** 줄 원본. 기본 `ledger_lines_v`. 테스트만 바꾼다. */
  source?: string;
};

const ZOOM_UNIT: Record<LedgerZoom, string> = { y: 'year', q: 'quarter', m: 'month' };
/** 기간 하나의 길이. `interval` 은 date_trunc 와 달리 quarter 를 단위로 받지 않는다. */
const ZOOM_LENGTH: Record<LedgerZoom, string> = { y: '1 year', q: '3 months', m: '1 month' };
const SOURCE = /^[a-z_][a-z0-9_]*$/;
const DEFAULT_SOURCE = 'ledger_lines_v';
/** 묶음 답의 개수 한도 — 고객마다 다른 값으로 묶어도 답이 수만 개가 되지 않게 한다. */
const MAX_GROUPS = 200;

class Params {
  readonly values: unknown[] = [];

  add(value: unknown, cast: string): string {
    this.values.push(value);
    return '$' + String(this.values.length) + '::' + cast;
  }
}

type Expr = (raw: string) => string;

function named(items: readonly LedgerNamed[], expr: Expr): string {
  return items.map((item) => `(${expr(item.expr)}) as ${item.name}`).join(', ');
}

/** 식 안의 `{today}` 를 날짜 변수로 바꾼다. 식이 실제로 쓸 때만 변수를 넘긴다 — 쿼리에 안 나타나는 변수는 DB 가 타입을 정하지 못한다. */
function todayExpr(today: string, params: Params): Expr {
  let todayParam: string | undefined;
  return (raw) => {
    if (!raw.includes('{today}')) return raw;
    todayParam ??= params.add(today, 'date');
    return raw.replaceAll('{today}', todayParam);
  };
}

/** 줄 단계 `l` — 줄 조건으로 거르고, 상품 이름 패턴에 걸린 줄에 `is_match` 를 붙인다. */
function linesCte(spec: LedgerSpec, source: string | undefined, params: Params, expr: Expr): string {
  const from = source ?? DEFAULT_SOURCE;
  if (!SOURCE.test(from)) throw new Error(`줄 원본 이름이 식별자 모양이 아니다: ${from}`);
  const where = expr(spec.lines_where ?? 'true');
  let match = 'true';
  if (spec.product_pattern !== undefined) {
    match = `(product_name ~* ${params.add(spec.product_pattern, 'text')}`;
    if (spec.product_exclude !== undefined) match += ` and product_name !~* ${params.add(spec.product_exclude, 'text')}`;
    match += ')';
  }
  // l 은 여러 번 읽히지만 통째로 실체화하면 수십만 줄을 매번 복사한다 — 읽을 때마다 뷰를 훑게 둔다.
  return `l as not materialized (select *, ${match} as is_match from ${from} where (${where}))`;
}

function baseCtes(spec: LedgerSpec, today: string, source: string | undefined, params: Params): { ctes: string[]; expr: Expr } {
  const expr = todayExpr(today, params);
  const ctes = [linesCte(spec, source, params, expr)];
  if (spec.per_period) {
    const unit = spec.per_period.unit;
    ctes.push(
      `p0 as (select customer_key as id, date_trunc('${unit}', ordered_on)::date as t, ${named(spec.per_period.values, expr)} from l group by 1, 2)`,
    );
    const windows = spec.per_period.windows?.length ? `, ${named(spec.per_period.windows, expr)}` : '';
    ctes.push(`p as (select *${windows} from p0)`);
    ctes.push(`e as (select id, ${named(spec.values, expr)} from p group by id)`);
  } else {
    ctes.push(`e as (select customer_key as id, ${named(spec.values, expr)} from l group by 1)`);
  }
  let prev = 'e';
  (spec.derived ?? []).forEach((item, i) => {
    ctes.push(`d${i} as (select *, (${expr(item.expr)}) as ${item.name} from ${prev})`);
    prev = `d${i}`;
  });
  ctes.push(`f0 as (select * from ${prev} where (${expr(spec.filter ?? 'true')}))`);
  const rank = spec.rank?.length ? `, ${named(spec.rank, expr)}` : '';
  ctes.push(`f1 as (select *${rank} from f0)`);

  let bin = 'null::int';
  if (spec.bins) {
    const on = expr(spec.bins.on);
    const cases = spec.bins.edges.map((edge, i) => `when (${on}) < ${edge} then ${i}`).join(' ');
    bin = `case ${cases} else ${spec.bins.edges.length} end`;
  } else if (spec.group_by !== undefined) {
    bin = `(${expr(spec.group_by)})::text`;
  }
  ctes.push(`f as materialized (select *, ${bin} as bin from f1 where (${expr(spec.rank_filter ?? 'true')}))`);
  return { ctes, expr };
}

function evidenceCte(spec: LedgerSpec, bin: number | string | null, params: Params, expr: Expr): string {
  const grouped = spec.bins !== undefined || spec.group_by !== undefined;
  const chosen = bin !== null && grouped ? ` and bin = ${params.add(bin, spec.bins ? 'int' : 'text')}` : '';
  return `ev as (select * from f where (${expr(spec.focus ?? 'true')})${chosen})`;
}

export function compileLedgerQuery(spec: LedgerSpec, options: LedgerRunOptions): { text: string; params: unknown[] } {
  const params = new Params();
  const { ctes, expr } = baseCtes(spec, options.today, options.source, params);
  const sort = expr(spec.grid?.sort ?? 'id');
  ctes.push(evidenceCte(spec, options.bin, params, expr));
  ctes.push(`top as (select * from ev order by ${sort} limit ${params.add(options.limit, 'int')})`);

  const measures = spec.measures ?? [{ name: 'n', expr: 'count(*)' }];
  const grouped = spec.bins !== undefined || spec.group_by !== undefined;
  const measureNames = measures.map((m) => `a.${m.name}`).join(', ');
  const measureExprs = measures.map((m) => `(${expr(m.expr)})`).join(', ');
  const answer = grouped
    ? `(select coalesce(json_agg(json_build_object('bin', a.bin, 'values', json_build_array(${measureNames})) order by a.bin), '[]'::json)
        from (select bin, ${named(measures, expr)} from f group by bin order by bin limit ${MAX_GROUPS}) a)`
    : `(select json_build_array(${measureExprs}) from f)`;

  const unit = ZOOM_UNIT[options.zoom];
  const cols = (spec.grid?.columns ?? []).map((column) => `top.${column.name}`).join(', ');
  const cellValue = spec.grid?.match_only ? 'coalesce(sum(x.amount) filter (where x.is_match), 0)' : 'sum(x.amount)';
  let trendValue = cellValue;
  if (spec.trend?.value === 'customers') trendValue = 'count(distinct x.customer_key)';
  if (spec.trend?.value === 'orders') trendValue = 'count(distinct x.order_key)';

  const text = `with ${ctes.join(',\n')}
select json_build_object(
  'answer', ${answer},
  'total', (select count(*) from ev),
  'rows', (select coalesce(json_agg(json_build_object('key', top.id, 'cols', json_build_array(${cols})) order by ${sort}), '[]'::json) from top),
  'cells', (select coalesce(json_agg(json_build_array(c.id, c.t, c.v)), '[]'::json)
            from (select x.customer_key as id, date_trunc('${unit}', x.ordered_on)::date as t, ${cellValue} as v
                  from l x join top on top.id = x.customer_key group by 1, 2) c where c.v <> 0),
  'trend', (select coalesce(json_agg(json_build_array(q.t, q.v) order by q.t), '[]'::json)
            from (select date_trunc('${unit}', x.ordered_on)::date as t, ${trendValue} as v
                  from l x join ev on ev.id = x.customer_key group by 1) q)
) as result`;
  return { text, params: params.values };
}

export function compileLedgerList(
  spec: LedgerSpec,
  options: { today: string; bin: number | string | null; limit: number; source?: string },
): { text: string; params: unknown[] } {
  const params = new Params();
  const { ctes, expr } = baseCtes(spec, options.today, options.source, params);
  ctes.push(evidenceCte(spec, options.bin, params, expr));
  const cols = (spec.grid?.columns ?? []).map((column) => `, ${column.name}`).join('');
  const sort = expr(spec.grid?.sort ?? 'id');
  const text = `with ${ctes.join(',\n')}
select json_build_array(id${cols}) as row from ev order by ${sort} limit ${params.add(options.limit, 'int')}`;
  return { text, params: params.values };
}

/**
 * 상품 이름 패턴에 걸린 이름들 — 화면이 «무엇이 걸렸는지» 보여 주는 데 쓴다.
 * 명세의 줄 조건·패턴 그대로 `l` 을 만들고 `is_match` 인 줄을 상품 이름으로 묶는다.
 * 결과 한 줄·한 칸 `result json` = `{ count, names: [{ name, amount, customers }] }`.
 */
export function compileLedgerMatched(spec: LedgerSpec, options: { today: string; limit: number; source?: string }): { text: string; params: unknown[] } {
  const params = new Params();
  const lines = linesCte(spec, options.source, params, todayExpr(options.today, params));
  const text = `with ${lines},
m as materialized (select product_name as name, sum(amount)::bigint as amount, count(distinct customer_key)::int as customers from l where is_match group by 1)
select json_build_object(
  'count', (select count(*) from m),
  'names', (select coalesce(json_agg(json_build_object('name', t.name, 'amount', t.amount, 'customers', t.customers) order by t.amount desc, t.name), '[]'::json)
            from (select * from m order by amount desc, name limit ${params.add(options.limit, 'int')}) t)
) as result`;
  return { text, params: params.values };
}

/**
 * 격자 칸 하나의 내역 — 그 고객이 그 기간에 산 것 전부(명세의 줄 조건·패턴과 무관하다).
 * 고정 글이고 고객 키·기간은 바인드 변수라 식 검사 대상이 없다.
 * 결과 한 줄·한 칸 `result json` = `{ count, amount, items: [{ name, amount, qty }] }`.
 */
export function compileLedgerCell(options: { key: string; period: string; zoom: LedgerZoom; limit: number; source?: string }): { text: string; params: unknown[] } {
  const from = options.source ?? DEFAULT_SOURCE;
  if (!SOURCE.test(from)) throw new Error(`줄 원본 이름이 식별자 모양이 아니다: ${from}`);
  const params = new Params();
  const key = params.add(options.key, 'text');
  const period = params.add(options.period, 'date');
  const text = `with m as materialized (
  select product_name as name, sum(amount)::bigint as amount, sum(qty)::int as qty
  from ${from}
  where customer_key = ${key} and ordered_on >= ${period} and ordered_on < ${period} + interval '${ZOOM_LENGTH[options.zoom]}'
  group by 1)
select json_build_object(
  'count', (select count(*) from m),
  'amount', (select coalesce(sum(amount), 0) from m),
  'items', (select coalesce(json_agg(json_build_object('name', t.name, 'amount', t.amount, 'qty', t.qty) order by t.amount desc, t.name), '[]'::json)
            from (select * from m order by amount desc, name limit ${params.add(options.limit, 'int')}) t)
) as result`;
  return { text, params: params.values };
}
