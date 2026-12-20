import { z } from 'zod';
import { BadRequestError } from '@app/shared';
import { assertSafeExpr, FRAME_NAMES } from './ledger-expr';

export { assertSafeExpr } from './ledger-expr';

/**
 * 고객 장부 질의의 «명세». 틀(대상 → 고객별 값 → 거르기 → 순위 → 묶기 → 세기)은 고정이고,
 * 칸 안의 식만 밖에서(AI 가) 쓴다. 식은 «식»이지 «쿼리»가 아니다 — 무엇을 받는지는 ledger-expr.ts 가 정한다.
 */

const NAME = /^[a-z_][a-z0-9_]{0,40}$/;
/** 틀이 쓰는 칸·CTE·별칭 이름 — 명세의 값 이름으로 쓰면 뜻이 흐려진다. */
const RESERVED = new Set<string>([...FRAME_NAMES, 'l', 'p0', 'p', 'e', 'f0', 'f1', 'f', 'ev', 'top', 'x', 'a', 'c', 'q']);
const DERIVED_CTE = /^d\d+$/;

function fail(where: string, reason: string): never {
  throw new BadRequestError(`명세의 ${where}: ${reason}`);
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

  // 이름부터 본다 — 식 검사가 «이 명세가 정의한 이름» 을 알아야 한다.
  const claim = (seen: Set<string>, item: { name: string }) => {
    if (RESERVED.has(item.name) || DERIVED_CTE.test(item.name)) fail(item.name, '틀이 쓰는 이름이라 쓸 수 없습니다');
    if (seen.has(item.name)) fail(item.name, '이름이 겹칩니다');
    seen.add(item.name);
  };
  const periodNames = new Set<string>();
  for (const item of [...(spec.per_period?.values ?? []), ...(spec.per_period?.windows ?? [])]) claim(periodNames, item);
  const customerNames = new Set<string>();
  for (const item of [...spec.values, ...(spec.derived ?? []), ...(spec.rank ?? [])]) claim(customerNames, item);
  // 세는 값의 이름은 답의 칸 이름일 뿐이라 뷰의 칸과 같아도 된다(예: amount). 묶음 칸 bin 과만 겹치지 않으면 된다.
  const measureNames = new Set<string>();
  for (const item of spec.measures ?? []) {
    if (item.name === 'bin') fail(item.name, '틀이 쓰는 이름이라 쓸 수 없습니다');
    if (measureNames.has(item.name)) fail(item.name, '이름이 겹칩니다');
    measureNames.add(item.name);
  }
  for (const column of spec.grid?.columns ?? []) {
    if (!customerNames.has(column.name)) fail(`grid.columns.${column.name}`, '고객별 값(values·derived·rank)의 이름이어야 합니다');
  }

  const names = new Set<string>([...FRAME_NAMES, ...periodNames, ...customerNames]);
  const check = (value: string | undefined, where: string) => {
    if (value !== undefined) assertSafeExpr(value, where, names);
  };
  const checkAll = (items: readonly { name: string; expr: string }[] | undefined, where: string) =>
    (items ?? []).forEach((item) => assertSafeExpr(item.expr, `${where}.${item.name}`, names));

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
  if (spec.grid?.sort !== undefined) assertSafeExpr(spec.grid.sort, 'grid.sort', names, { list: true });

  if (spec.bins && spec.group_by !== undefined) fail('bins', 'bins 와 group_by 는 함께 쓸 수 없습니다');
  if (spec.shape === 'bars' && !spec.bins && spec.group_by === undefined) fail('shape', 'bars 는 bins 나 group_by 가 있어야 합니다');
  if (spec.bins && spec.bins.edges.some((edge, i, edges) => i > 0 && edge <= edges[i - 1])) fail('bins.edges', '오름차순이어야 합니다');
  return spec;
}
