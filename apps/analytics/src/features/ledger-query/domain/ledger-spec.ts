import { z } from 'zod';
import { BadRequestError } from '@app/shared';

/**
 * 고객 장부 질의의 «명세». 틀(대상 → 고객별 값 → 거르기 → 순위 → 묶기 → 세기)은 고정이고,
 * 칸 안의 식만 밖에서(AI 가) 쓴다. 식은 «식»이지 «쿼리»가 아니다 — 쿼리 낱말이 들어간 조각은 받지 않는다.
 * 여기의 검사는 보조선이다. 본 방어선은 뷰 하나만 읽는 전용 계정이다.
 */

const NAME = /^[a-z_][a-z0-9_]{0,40}$/;
const RESERVED = new Set(['id', 'bin', 't']);
const MAX_EXPR = 2000;

/** 낱말 단위로 막는 것. `from` 은 `extract(year from x)`·`is distinct from` 이 쓰므로 막지 않는다. */
const BANNED_WORD = /\b(select|table|join|union|with|into|copy|grant|set|do|call)\b/i;
const BANNED_IDENT = /\b(pg_\w*|lo_\w*|dblink\w*|current_setting|set_config|query_to_xml\w*|table_to_xml\w*|database_to_xml\w*|schema_to_xml\w*|txid\w*|nextval|setval|information_schema)\b/i;
const PLACEHOLDER = /\{[^}]*\}/g;

function fail(where: string, reason: string): never {
  throw new BadRequestError(`명세의 ${where}: ${reason}`);
}

export function assertSafeExpr(expr: string, where: string): void {
  if (expr.trim().length === 0) fail(where, '식이 비었습니다');
  if (expr.length > MAX_EXPR) fail(where, `식이 너무 깁니다 (${MAX_EXPR}자까지)`);
  if (expr.includes(';')) fail(where, '세미콜론은 쓸 수 없습니다');
  if (expr.includes('--') || expr.includes('/*')) fail(where, '주석은 쓸 수 없습니다');
  if (/\$[A-Za-z_]*\$/.test(expr)) fail(where, '달러 따옴표는 쓸 수 없습니다');
  if (expr.includes('\\')) fail(where, '역슬래시는 쓸 수 없습니다');
  const word = BANNED_WORD.exec(expr);
  if (word) fail(where, `식에는 쿼리 낱말(${word[1].toLowerCase()})을 쓸 수 없습니다 — 계산식만 씁니다`);
  const ident = BANNED_IDENT.exec(expr);
  if (ident) fail(where, `쓸 수 없는 이름입니다: ${ident[1]}`);
  for (const placeholder of expr.match(PLACEHOLDER) ?? []) {
    if (placeholder !== '{today}') fail(where, `모르는 자리표시입니다: ${placeholder}`);
  }
}

const name = z.string().regex(NAME);
const expr = z.string();
const named = z.strictObject({ name, expr, label: z.string().max(60).optional() });
const measure = z.strictObject({
  name,
  expr,
  label: z.string().max(60).optional(),
  unit: z.string().max(10).optional(),
  money: z.boolean().optional(),
});
const column = z.strictObject({ name, label: z.string().max(60).optional(), money: z.boolean().optional() });
const pattern = z.string().min(1).max(200);

const ledgerSpecSchema = z.strictObject({
  title: z.string().max(100).optional(),
  reading: z.array(z.tuple([z.string().max(40), z.string().max(400)])).max(20).optional(),
  caveats: z.array(z.string().max(400)).max(10).optional(),
  entity: z.literal('customer'),
  product_pattern: pattern.optional(),
  product_exclude: pattern.optional(),
  lines_where: expr.optional(),
  per_period: z
    .strictObject({
      unit: z.enum(['day', 'week', 'month', 'quarter', 'year']),
      values: z.array(named).min(1).max(10),
      windows: z.array(named).max(10).optional(),
    })
    .optional(),
  values: z.array(named).min(1).max(20),
  derived: z.array(named).max(20).optional(),
  filter: expr.optional(),
  rank: z.array(named).max(10).optional(),
  rank_filter: expr.optional(),
  bins: z.strictObject({ on: expr, edges: z.array(z.number().finite()).min(1).max(20) }).optional(),
  group_by: expr.optional(),
  measures: z.array(measure).min(1).max(10).optional(),
  focus: expr.optional(),
  shape: z.enum(['number', 'bars', 'trend', 'grid']),
  trend: z.strictObject({ value: z.enum(['amount', 'customers', 'orders']) }).optional(),
  grid: z
    .strictObject({ sort: expr.optional(), columns: z.array(column).max(10).optional(), match_only: z.boolean().optional() })
    .optional(),
});

export type LedgerSpec = z.infer<typeof ledgerSpecSchema>;
export type LedgerNamed = z.infer<typeof named>;
export type LedgerMeasure = z.infer<typeof measure>;
export type LedgerColumn = z.infer<typeof column>;

export function parseLedgerSpec(input: unknown): LedgerSpec {
  const parsed = ledgerSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    fail(issue.path.join('.') || '모양', issue.message);
  }
  const spec = parsed.data;

  const check = (value: string | undefined, where: string) => {
    if (value !== undefined) assertSafeExpr(value, where);
  };
  const checkAll = (items: readonly { name: string; expr: string }[] | undefined, where: string) =>
    (items ?? []).forEach((item) => assertSafeExpr(item.expr, `${where}.${item.name}`));

  check(spec.lines_where, 'lines_where');
  checkAll(spec.per_period?.values, 'per_period.values');
  checkAll(spec.per_period?.windows, 'per_period.windows');
  checkAll(spec.values, 'values');
  checkAll(spec.derived, 'derived');
  check(spec.filter, 'filter');
  checkAll(spec.rank, 'rank');
  check(spec.rank_filter, 'rank_filter');
  check(spec.bins?.on, 'bins.on');
  check(spec.group_by, 'group_by');
  checkAll(spec.measures, 'measures');
  check(spec.focus, 'focus');
  check(spec.grid?.sort, 'grid.sort');

  // 고객별 값의 이름은 한 벌이다 — 뒤 칸이 앞 칸의 이름을 식에서 쓴다.
  const seen = new Set<string>();
  for (const item of [...spec.values, ...(spec.derived ?? []), ...(spec.rank ?? [])]) {
    if (RESERVED.has(item.name)) fail(item.name, '이 이름은 쓸 수 없습니다 (id · bin · t)');
    if (seen.has(item.name)) fail(item.name, '이름이 겹칩니다');
    seen.add(item.name);
  }
  const periodSeen = new Set<string>();
  for (const item of [...(spec.per_period?.values ?? []), ...(spec.per_period?.windows ?? [])]) {
    if (RESERVED.has(item.name)) fail(item.name, '이 이름은 쓸 수 없습니다 (id · bin · t)');
    if (periodSeen.has(item.name)) fail(item.name, '이름이 겹칩니다');
    periodSeen.add(item.name);
  }
  if (spec.bins && spec.group_by !== undefined) fail('bins', 'bins 와 group_by 는 함께 쓸 수 없습니다');
  if (spec.shape === 'bars' && !spec.bins && spec.group_by === undefined) fail('shape', 'bars 는 bins 나 group_by 가 있어야 합니다');
  if (spec.bins && spec.bins.edges.some((edge, i, edges) => i > 0 && edge <= edges[i - 1])) fail('bins.edges', '오름차순이어야 합니다');
  return spec;
}
