import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * 재고 배정 3단계(contract) — 지울 칼럼이 생산 코드에 다시 들어오지 않게 지킨다.
 *
 * 지울 칼럼: `fulfillment_orders.stock_allocation`, `shipment_lines.demand_requested_at`,
 * `stock_reservations.requested_at`·`timeout_at`·`fulfillment_order_item_id`, 그리고 옛 출고주문 대상 예약(`'FULFILLMENT_ORDER'`).
 * 칼럼을 지우는 마이그(PR2)를 적용하면 raw SQL 의 `r.requested_at` 같은 참조는 타입 검사가 못 잡고 런타임에 죽는다 —
 * 그래서 이 가드가 그 참조를 생산 코드에서 0 으로 묶는다.
 *
 * 텍스트 가드라 drizzle `alias()`·`.as()` 별칭과 문자열 조립으로 만든 이름은 못 본다.
 *
 * PR1 에서는 스키마가 칼럼을 아직 정의하므로 스키마 파일 하나와 «읽지 않는다»를 적은 `Omit` 두 곳이 예외다.
 * 예외가 낡지 않게, 예외 자리에 실제로 그 칼럼이 있는지도 단언한다. PR2 가 칼럼을 지우면서 예외를 없애고 이 단언을 뒤집는다.
 *
 * 알려진 한계: 파일 텍스트의 정규식 검사다 — 문자열 조립으로 만든 칼럼 이름은 못 잡는다.
 */
const REPO_ROOT = join(__dirname, '../../../../../..');

/** 검사할 생산 코드 뿌리. 다른 앱이 지울 칼럼을 읽게 되면 여기에 더한다. */
const GUARDED_ROOTS = ['apps/core/src', 'apps/admin-web/src', 'native/warehouse-app/src', 'scripts'];

const SCANNED_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|sql|sh)$/;
const EXCLUDED_PATH = /(\.spec\.|\.test\.|\/__support__\/|\/__fixtures__\/|\/drizzle\/|\/node_modules\/)/;

/** 칼럼을 정의하는 스키마 — PR2 가 칼럼과 함께 이 예외를 없앤다. */
const SCHEMA_EXCEPTION = 'apps/core/src/modules/inventory/schema/inventory.schema.ts';

/** «옛 순번 칼럼은 읽지 않는다»를 타입으로 적은 자리 — 칼럼이 스키마에 있는 동안만 필요하다. PR2 가 `Omit` 과 함께 없앤다. */
const OMIT_DEMAND_REQUESTED_AT = /Omit<typeof wmsTables\.shipmentLines\.\$inferSelect, 'demandRequestedAt'>/;
const OMIT_EXCEPTION_FILES = [
  'apps/core/src/modules/fulfillment/services/consolidation.service.ts',
  'apps/core/src/modules/fulfillment/services/shipment-aggregate.ts',
];

const LINE_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'fulfillment_orders.stock_allocation', pattern: /\bstock_allocation\b(?!_)/ },
  { name: 'shipment_lines.demand_requested_at', pattern: /\bdemand_requested_at\b|\bdemandRequestedAt\b/ },
  { name: 'stock_reservations.timeout_at', pattern: /\btimeout_at\b/ },
  {
    name: 'stock_reservations 지울 칼럼(drizzle)',
    pattern: /stockReservations\.(requestedAt|timeoutAt|fulfillmentOrderItemId)\b/,
  },
  { name: "옛 출고주문 대상 예약 'FULFILLMENT_ORDER'", pattern: /['"]FULFILLMENT_ORDER['"]/ },
];

/** `stock_reservations` 다음에 오지만 별칭이 아닌 SQL 낱말 */
const SQL_WORDS = new Set([
  'where',
  'set',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'cross',
  'natural',
  'on',
  'using',
  'values',
  'group',
  'order',
  'limit',
  'for',
  'union',
  'returning',
  'select',
  'and',
  'or',
  'default',
  'add',
  'alter',
  'drop',
  'rename',
  'owner',
  'is',
  'to',
  'in',
  'with',
  'as',
]);

/** 예약 표를 여는 자리 — 이름 그대로(`stock_reservations`)이거나 drizzle 보간(`${t.stockReservations}`·`${wmsTables.stockReservations}`) */
const RESERVATION_TABLE = String.raw`(?:\bstock_reservations\b|\$\{[\w.]*\bstockReservations\})`;

/** 파일 안에서 예약 표를 여는 별칭(테이블 이름 그대로 쓰는 경우 포함) */
function reservationAliasesOf(source: string): string[] {
  if (!new RegExp(RESERVATION_TABLE).test(source)) return [];
  const aliases = new Set<string>(['stock_reservations']);
  for (const match of source.matchAll(new RegExp(`${RESERVATION_TABLE}(?:\\s+as)?\\s+([a-z_][a-z0-9_]*)`, 'gi'))) {
    const alias = match[1];
    if (!SQL_WORDS.has(alias.toLowerCase())) aliases.add(alias);
  }
  return [...aliases];
}

/** 줄 패턴 판정 — 한 파일의 위반 줄을 `파일:줄 [이름] 본문` 으로 돌려준다 */
function lineHitsOf(file: string, source: string): string[] {
  const hits: string[] = [];
  source.split('\n').forEach((line, index) => {
    const checked = OMIT_EXCEPTION_FILES.includes(file) ? line.replace(OMIT_DEMAND_REQUESTED_AT, '') : line;
    for (const { name, pattern } of LINE_PATTERNS) {
      if (pattern.test(checked)) hits.push(`${file}:${index + 1} [${name}] ${line.trim()}`);
    }
  });
  return hits;
}

/** 별칭 판정 — 예약 표를 여는 파일에서 그 별칭으로 지울 칼럼을 읽는 줄을 돌려준다 */
function aliasHitsOf(file: string, source: string): string[] {
  const aliases = reservationAliasesOf(source);
  if (aliases.length === 0) return [];
  const pattern = new RegExp(`\\b(${aliases.join('|')})\\.(requested_at|fulfillment_order_item_id)\\b`);
  const hits: string[] = [];
  source.split('\n').forEach((line, index) => {
    if (pattern.test(line)) hits.push(`${file}:${index + 1} ${line.trim()}`);
  });
  return hits;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'drizzle') continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
}

function productionFiles(): string[] {
  const files: string[] = [];
  for (const root of GUARDED_ROOTS) walk(join(REPO_ROOT, root), files);
  return files
    .map((file) => relative(REPO_ROOT, file))
    .filter((file) => SCANNED_EXTENSIONS.test(file) && !EXCLUDED_PATH.test(`/${file}`));
}

const readRepo = (file: string) => readFileSync(join(REPO_ROOT, file), 'utf8');

describe('재고 배정 contract 가드 — 지울 칼럼을 생산 코드가 읽거나 쓰지 않는다', () => {
  const files = productionFiles();

  it('검사할 뿌리가 실제로 있고 파일을 읽는다', () => {
    for (const root of GUARDED_ROOTS) {
      expect(files.some((file) => file.startsWith(`${root}/`))).toBe(true);
    }
    expect(files).toEqual(expect.arrayContaining([SCHEMA_EXCEPTION, ...OMIT_EXCEPTION_FILES]));
  });

  it('지울 칼럼·옛 대상 이름이 스키마 밖 생산 코드에 없다', () => {
    const hits = files.filter((file) => file !== SCHEMA_EXCEPTION).flatMap((file) => lineHitsOf(file, readRepo(file)));
    expect(hits).toEqual([]);
  });

  it('예약 표를 여는 SQL 이 그 별칭으로 requested_at·fulfillment_order_item_id 를 읽지 않는다', () => {
    const hits = files.filter((file) => file !== SCHEMA_EXCEPTION).flatMap((file) => aliasHitsOf(file, readRepo(file)));
    expect(hits).toEqual([]);
  });

  it('판정이 표본에서 실제로 위반을 잡는다(음성 대조)', () => {
    const judge = (source: string) => [...lineHitsOf('sample.ts', source), ...aliasHitsOf('sample.ts', source)];

    expect(judge('SELECT r.id FROM stock_reservations r\n WHERE r.requested_at < now()')).toEqual([
      'sample.ts:2 WHERE r.requested_at < now()',
    ]);
    expect(
      judge(
        'sql`select 1\n  join ${t.stockReservations} as r on r.shipment_line_id = sl.id\n  where r.fulfillment_order_item_id is null`',
      ),
    ).toEqual(['sample.ts:3 where r.fulfillment_order_item_id is null`']);
    expect(judge('sql`from ${wmsTables.stockReservations} sr where sr.requested_at is null`')).toHaveLength(1);
    expect(judge('eq(wmsTables.stockReservations.timeoutAt, x)')).toHaveLength(1);
    expect(judge("eq(r.targetType, 'FULFILLMENT_ORDER')")).toHaveLength(1);
    // 예약 표를 열지 않는 파일의 같은 이름 칼럼은 위반이 아니다
    expect(judge('SELECT cr.requested_at FROM sales_order_cancellation_requests cr')).toEqual([]);
  });

  it('별칭 찾기가 SQL 낱말을 별칭으로 잡지 않고 보간된 표도 본다', () => {
    expect(
      reservationAliasesOf(
        'FROM stock_reservations r JOIN x ON 1; FROM stock_reservations AS sr WHERE; UPDATE stock_reservations SET',
      ).sort(),
    ).toEqual(['r', 'sr', 'stock_reservations']);
    expect(
      reservationAliasesOf(
        'join ${t.stockReservations} as rr on 1; from ${wmsTables.stockReservations} res\n where',
      ).sort(),
    ).toEqual(['res', 'rr', 'stock_reservations']);
    expect(reservationAliasesOf('from ${wmsTables.stockReservations}\n where x')).toEqual(['stock_reservations']);
  });

  it('예외가 낡지 않았다 — 스키마는 아직 지울 칼럼을 정의한다(PR2 가 «없다»로 뒤집는다)', () => {
    const schema = readRepo(SCHEMA_EXCEPTION);
    expect(schema).toMatch(/stockAllocation: varchar\('stock_allocation'/);
    expect(schema).toMatch(/demandRequestedAt: timestamp\('demand_requested_at'/);
    const start = schema.indexOf("pgTable(\n  'stock_reservations'");
    expect(start).toBeGreaterThan(-1);
    const reservationsTable = schema.slice(start, schema.indexOf('\n);', start));
    expect(reservationsTable).toMatch(/timeoutAt: timestamp\('timeout_at'/);
    expect(reservationsTable).toMatch(/requestedAt: timestamp\('requested_at'/);
    expect(reservationsTable).toMatch(/fulfillmentOrderItemId: uuid\('fulfillment_order_item_id'\)/);
  });

  it.each(OMIT_EXCEPTION_FILES)('예외가 낡지 않았다 — %s 는 아직 demandRequestedAt 을 Omit 한다', (file) => {
    expect(readRepo(file)).toMatch(OMIT_DEMAND_REQUESTED_AT);
  });
});
