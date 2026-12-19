#!/usr/bin/env tsx
/**
 * Medusa 2.24 전환(#1215)의 DB 작업 — 점검·복제·대조·복원. 절차는 docs/runbooks/medusa-2-24-upgrade.md.
 *
 *   cd deployments/lcnine/services
 *   npx sst shell --stage live -- npx tsx ../../../scripts/ops/medusa-224-db.ts <명령> [--apply]
 *
 *   precheck   읽기 전용. 마이그레이션이 멈출 데이터가 있는지, 복제할 권한이 있는지 본다
 *   copy       medusa 를 medusa_pre224 로 복제한다(서버 안에서, 파일을 남기지 않는다)
 *   verify     읽기 전용. 마이그레이션 뒤 medusa 를 복제본과 대조한다
 *   restore    medusa 를 medusa_failed224 로 치우고 복제본을 medusa 로 되돌린다
 *   drop-copy  복제본을 지운다 ⛔
 *
 * copy·restore·drop-copy 는 --apply 없이는 무엇을 할지만 보여 준다. 접속이 남아 있으면 거절한다 — 끊지는 않는다.
 * 종료 코드: 0 통과, 1 문제 있음.
 */
import type { Sql } from 'postgres';
import { createServiceConnection } from '../seeding/lib/db-connection';

const LIVE = 'medusa';
const COPY = 'medusa_pre224';
const FAILED = 'medusa_failed224';
const COMMANDS = ['precheck', 'copy', 'verify', 'restore', 'drop-copy'] as const;
/** 마이그레이션이 행을 늘리거나 줄이면 안 되는 테이블 */
const SAME_COUNT = [
  'product',
  'product_variant',
  'product_option',
  'product_option_value',
  'price',
  'customer',
  'cart',
  'order',
  'order_line_item',
  'payment',
  'refund',
  'promotion',
];

let failed = false;
const ok = (msg: string) => console.log(`  ✓ ${msg}`);
const bad = (msg: string) => {
  failed = true;
  console.log(`  ✗ ${msg}`);
};

async function withDb<T>(database: string, readOnly: boolean, work: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = createServiceConnection(database, {
    max: 1,
    ...(readOnly ? { connection: { default_transaction_read_only: true } } : {}),
  });
  try {
    return await work(sql);
  } finally {
    await sql.end();
  }
}

async function exists(admin: Sql, name: string): Promise<boolean> {
  return (await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).length > 0;
}

/** 남은 접속이 있으면 적고 false. 접속이 있으면 복제·이름 바꾸기가 실패하고, 억지로 끊으면 누가 쓰고 있었는지 모른다 */
async function noConnections(admin: Sql, name: string): Promise<boolean> {
  const rows = await admin`
    SELECT coalesce(nullif(application_name, ''), '(이름 없음)') AS app, client_addr::text AS addr, count(*)::int AS n
    FROM pg_stat_activity WHERE datname = ${name} GROUP BY 1, 2`;
  for (const r of rows) bad(`${name} 에 접속이 남아 있다: ${r.app} ${r.addr ?? ''} ${r.n}개`);
  if (rows.length === 0) ok(`${name} 접속 0`);
  return rows.length === 0;
}

async function precheck(): Promise<void> {
  await withDb(LIVE, true, async (sql) => {
    const [dup] = await sql`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM order_shipping_method_adjustment WHERE deleted_at IS NULL
        GROUP BY shipping_method_id HAVING count(*) > 1) t`;
    if (dup.n === 0) ok('배송비 할인이 겹친 배송 방법 0');
    else bad(`배송비 할인이 겹친 배송 방법 ${dup.n} — UNIQUE 인덱스를 만들다 멈춘다`);

    const number = String.raw`^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$`;
    const [dim] = await sql`
      SELECT count(*)::int AS n FROM (
        SELECT weight::text w, length::text l, height::text h, width::text d FROM product
        UNION ALL SELECT weight::text, length::text, height::text, width::text FROM product_variant) t
      WHERE EXISTS (SELECT 1 FROM unnest(ARRAY[w, l, h, d]) v WHERE v IS NOT NULL AND v !~ ${number})`;
    if (dim.n === 0) ok('숫자로 못 바꾸는 치수 0');
    else bad(`숫자로 못 바꾸는 치수가 있는 행 ${dim.n} — 타입 변경에서 멈춘다`);
  });
  await withDb('postgres', true, async (admin) => {
    const [db] = await admin`
      SELECT pg_get_userbyid(datdba) AS owner, current_user::text AS me, pg_size_pretty(pg_database_size(datname)) AS size,
             (SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user) AS createdb,
             pg_has_role(current_user, datdba, 'USAGE') AS owns
      FROM pg_database WHERE datname = ${LIVE}`;
    if (db.owns && db.createdb)
      ok(`복제할 수 있다 (소유자 ${db.owner}, 크기 ${db.size}) — 인스턴스 여유 공간이 이보다 커야 한다`);
    else bad(`복제할 수 없다: 소유자 ${db.owner}, 접속 ${db.me}, CREATEDB=${db.createdb}`);
    for (const name of [COPY, FAILED])
      if (await exists(admin, name)) bad(`${name} 이 이미 있다 — 무엇인지 확인한 뒤 정리한다`);
  });
}

async function copy(apply: boolean): Promise<void> {
  await withDb('postgres', !apply, async (admin) => {
    if (await exists(admin, COPY)) return bad(`${COPY} 이 이미 있다 — 덮어쓰지 않는다`);
    if (!(await noConnections(admin, LIVE))) return;
    if (!apply) return ok(`--apply 를 붙이면 ${LIVE} → ${COPY} 로 복제한다`);
    const started = Date.now();
    await admin`CREATE DATABASE ${admin(COPY)} TEMPLATE ${admin(LIVE)}`;
    ok(`${COPY} 복제 완료 (${((Date.now() - started) / 1000).toFixed(1)}초)`);
  });
  if (apply && !failed) await compareCounts();
}

const counts = (database: string): Promise<Map<string, number>> =>
  withDb(database, true, async (sql) => {
    const out = new Map<string, number>();
    for (const t of SAME_COUNT) out.set(t, (await sql`SELECT count(*)::int AS n FROM ${sql(t)}`)[0].n);
    return out;
  });

async function compareCounts(): Promise<void> {
  const [before, after] = [await counts(COPY), await counts(LIVE)];
  const diff = SAME_COUNT.filter((t) => before.get(t) !== after.get(t));
  for (const t of diff) bad(`${t} 행 수가 다르다: 복제본 ${before.get(t)} → 지금 ${after.get(t)}`);
  if (diff.length === 0) ok(`테이블 ${SAME_COUNT.length}개의 행 수가 복제본과 같다 (주문 ${after.get('order')}건)`);
}

async function verify(): Promise<void> {
  await compareCounts();
  await withDb(LIVE, true, async (sql) => {
    const old = await sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'product_option' AND column_name = 'product_id'`;
    if (old.length > 0) return bad('product_option.product_id 가 남아 있다 — 마이그레이션이 끝나지 않았다');
    ok('상품 옵션 스키마가 새 모양이다');
    const [o] =
      await sql`SELECT count(*) FILTER (WHERE NOT is_exclusive)::int AS shared FROM product_option WHERE deleted_at IS NULL`;
    if (o.shared === 0) ok('옵션이 전부 상품 전용이다');
    else bad(`상품 전용이 아닌 옵션 ${o.shared}개`);
  });
}

async function restore(apply: boolean): Promise<void> {
  await withDb('postgres', !apply, async (admin) => {
    if (!(await exists(admin, COPY))) return bad(`${COPY} 이 없다 — 되돌릴 것이 없다`);
    if (await exists(admin, FAILED)) return bad(`${FAILED} 이 이미 있다`);
    const free = [await noConnections(admin, LIVE), await noConnections(admin, COPY)];
    if (free.includes(false)) return;
    if (!apply) return ok(`--apply 를 붙이면 ${LIVE} → ${FAILED}, ${COPY} → ${LIVE} 로 이름을 바꾼다`);
    await admin.begin(async (tx) => {
      await tx`ALTER DATABASE ${tx(LIVE)} RENAME TO ${tx(FAILED)}`;
      await tx`ALTER DATABASE ${tx(COPY)} RENAME TO ${tx(LIVE)}`;
    });
    ok(`되돌렸다. 2.24 쪽 DB 는 ${FAILED} 로 남아 있다`);
  });
}

async function dropCopy(apply: boolean): Promise<void> {
  await withDb('postgres', !apply, async (admin) => {
    if (!(await exists(admin, COPY))) return bad(`${COPY} 이 없다`);
    if (!apply) return ok(`--apply 를 붙이면 ${COPY} 를 지운다. 그 뒤로는 이 전환을 되돌릴 수 없다`);
    await admin`DROP DATABASE ${admin(COPY)}`;
    ok(`${COPY} 를 지웠다`);
  });
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const unknown = rest.filter((a) => a !== '--apply');
  if (!(COMMANDS as readonly string[]).includes(command) || unknown.length > 0) {
    console.error(`사용법: medusa-224-db.ts <${COMMANDS.join('|')}> [--apply]`);
    process.exit(1);
  }
  const apply = rest.includes('--apply');
  console.log(`${command}${apply ? ' --apply' : ''}`);
  if (command === 'precheck') await precheck();
  else if (command === 'copy') await copy(apply);
  else if (command === 'verify') await verify();
  else if (command === 'restore') await restore(apply);
  else await dropCopy(apply);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
