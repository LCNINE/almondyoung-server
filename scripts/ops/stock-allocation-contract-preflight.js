// scripts/ops/stock-allocation-contract-preflight.js
// READ ONLY. 재고 배정 3단계 PR2(옛 칼럼 DROP) — sst deploy 직전, 그리고 db:migrate 직전·직후에 테넌트 core DB 마다 한 번씩.
//   ① 지울 칼럼에 값이 든 행 수 — stock_allocation<>'normal'·예약 timeout_at/fulfillment_order_item_id·
//      예약 status IN ('pending','active') 는 0 이어야 한다(아니면 «멈추고 사람에게»).
//      demand_requested_at·예약 requested_at 은 값만 보인다(그대로 DROP 하기로 정했다).
//   ② 지울 칼럼에 기대는 뷰(pg_depend) = 없어야 한다(있으면 DROP COLUMN 이 실패한다)
//   ③ journal 수(이 체크아웃) ↔ drizzle.__drizzle_migrations 행 수, 대기 마이그 — 배포할 커밋을 체크아웃한 채로 돌린다
//   ④ 칼럼이 이미 없으면 «적용됨» 을 출력하고 ① 은 건너뛴다
//   ⑤ 마이그가 이름으로 지우는 객체 다섯(CHECK 하나·FK 하나·인덱스 셋)이 있고 새 CHECK 는 아직 없음(적용 전 ④ 5/5 일 때만).
//      적용 뒤(④ 0)에는 새 CHECK 가 있는지만 본다. FK 이름은 63자로 잘려 저장되므로 앞 63자로 비교한다
// 실행(사람): sst tunnel 을 띄운 뒤
//   cd deployments/lcnine/services && npx sst shell --stage live -- node -e "$(cat ../../../scripts/ops/stock-allocation-contract-preflight.js)"
//   다른 테넌트 core DB: DB_NAME=<테넌트 core DB> 를 앞에 붙인다(기본 'core').
// 로컬(스크래치 DB): SST_RESOURCE_Db 가 없으면 DATABASE_URL 로 붙는다. DB_NAME 은 무시된다.
//   DATABASE_URL=postgresql://…/<스크래치 DB> node scripts/ops/stock-allocation-contract-preflight.js
//   (journal 경로는 JOURNAL_PATH 로 바꿀 수 있다)
const fs = require('fs');
const path = require('path');
const postgres = require('postgres');

function connect() {
  if (process.env.SST_RESOURCE_Db) {
    const d = JSON.parse(process.env.SST_RESOURCE_Db);
    return postgres({
      host: process.env.DB_TUNNEL_HOST || d.host,
      port: Number(process.env.DB_TUNNEL_PORT || d.port),
      username: d.username,
      password: d.password,
      database: process.env.DB_NAME || 'core',
      ssl: 'require',
      max: 1,
    });
  }
  if (!process.env.DATABASE_URL) {
    console.error('SST_RESOURCE_Db 도 DATABASE_URL 도 없다');
    process.exit(1);
  }
  return postgres(process.env.DATABASE_URL, { max: 1 });
}
const sql = connect();

const DROPPED_CHECK = 'ck_fulfillment_orders_stock_allocation';
const DROPPED_FK = 'stock_reservations_fulfillment_order_item_id_fulfillment_order_items_id_fk';
const DROPPED_INDEXES = [
  'idx_fulfillment_orders_stock_priority',
  'idx_stock_reservations_fulfillment_order_item',
  'idx_stock_reservations_requested_at',
];
const NEW_CHECK = 'ck_stock_reservations_status_live';

const CONTRACT_TAG = '20261130151424_drop-legacy-stock-allocation-columns';

(async () => {
  let stop = false;
  try {
    await sql.begin('read only', async (tx) => {
      const [{ n: remaining }] = await tx`
        SELECT COUNT(*)::int AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND (
             (table_name = 'fulfillment_orders' AND column_name = 'stock_allocation')
          OR (table_name = 'shipment_lines' AND column_name = 'demand_requested_at')
          OR (table_name = 'stock_reservations' AND column_name IN ('requested_at', 'timeout_at', 'fulfillment_order_item_id')))`;

      if (remaining === 0) {
        console.log('④ 지울 칼럼이 이미 없다 — contract 마이그가 적용됐다(① 건너뜀)');
      } else if (remaining !== 5) {
        stop = true;
        console.log(`④ ✗ 지울 칼럼 ${remaining}/5 개만 남은 중간 상태다 — ① 건너뜀. 멈추고 사람에게`);
      } else {
        console.log('④ 지울 칼럼 5/5 개가 남아 있다 — 아직 적용 전');
        const [v] = await tx`
          SELECT
            (SELECT COUNT(*) FROM fulfillment_orders WHERE stock_allocation <> 'normal')::int AS fo_stock_allocation_not_normal,
            (SELECT COUNT(*) FROM shipment_lines WHERE demand_requested_at IS NOT NULL)::int AS shipment_lines_demand_requested_at,
            (SELECT COUNT(*) FROM stock_reservations WHERE requested_at IS NOT NULL)::int AS reservations_requested_at,
            (SELECT COUNT(*) FROM stock_reservations WHERE timeout_at IS NOT NULL)::int AS reservations_timeout_at,
            (SELECT COUNT(*) FROM stock_reservations WHERE fulfillment_order_item_id IS NOT NULL)::int AS reservations_fo_item_id,
            (SELECT COUNT(*) FROM stock_reservations WHERE status IN ('pending', 'active'))::int AS reservations_pending_active`;
        console.log('① 지울 칼럼의 값(값만 보는 것: shipment_lines_demand_requested_at·reservations_requested_at):', v);
        const mustBeZero = [
          'fo_stock_allocation_not_normal',
          'reservations_timeout_at',
          'reservations_fo_item_id',
          'reservations_pending_active',
        ].filter((k) => v[k] > 0);
        if (mustBeZero.length > 0) {
          stop = true;
          console.log('   ✗ 0 이어야 하는데 아니다 — 멈추고 사람에게:', mustBeZero.join(', '));
        } else {
          console.log('   ✓ 0 이어야 하는 네 값이 모두 0');
        }
      }

      const [o] = await tx`
        SELECT
          (SELECT COUNT(*) FROM pg_constraint WHERE contype = 'c' AND conname = ${DROPPED_CHECK})::int AS dropped_check,
          (SELECT COUNT(*) FROM pg_constraint WHERE contype = 'f' AND conname = left(${DROPPED_FK}::text, 63))::int AS dropped_fk,
          (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ${tx(DROPPED_INDEXES)})::int AS dropped_indexes,
          (SELECT COUNT(*) FROM pg_constraint WHERE contype = 'c' AND conname = ${NEW_CHECK})::int AS new_check`;
      if (remaining === 5) {
        const bad = [];
        if (o.dropped_check !== 1) bad.push(DROPPED_CHECK);
        if (o.dropped_fk !== 1) bad.push('지울 FK(stock_reservations → fulfillment_order_items)');
        if (o.dropped_indexes !== 3) bad.push(`지울 인덱스 3개 중 ${o.dropped_indexes}개`);
        if (o.new_check !== 0) bad.push(`${NEW_CHECK} 가 이미 있다`);
        if (bad.length > 0) stop = true;
        console.log(
          bad.length === 0
            ? '⑤ ✓ 지울 객체 다섯(CHECK·FK·인덱스 셋)이 있고 새 CHECK 는 아직 없다'
            : `⑤ ✗ 마이그가 이름으로 지우는 객체와 어긋난다 — 멈추고 사람에게: ${bad.join(', ')}`,
        );
      } else if (remaining === 0) {
        if (o.new_check !== 1) stop = true;
        console.log(o.new_check === 1 ? `⑤ ✓ ${NEW_CHECK} 있음` : `⑤ ✗ ${NEW_CHECK} 가 없다`);
      }

      const deps = await tx`
        SELECT DISTINCT c.relname AS dependent_view, t.relname AS on_table, a.attname AS col
        FROM pg_depend dep
        JOIN pg_class t ON t.oid = dep.refobjid
        JOIN pg_attribute a ON a.attrelid = dep.refobjid AND a.attnum = dep.refobjsubid
        JOIN pg_rewrite r ON r.oid = dep.objid
        JOIN pg_class c ON c.oid = r.ev_class
        WHERE dep.classid = 'pg_rewrite'::regclass
          AND c.oid <> t.oid
          AND ((t.relname = 'fulfillment_orders' AND a.attname = 'stock_allocation')
            OR (t.relname = 'shipment_lines' AND a.attname = 'demand_requested_at')
            OR (t.relname = 'stock_reservations' AND a.attname IN ('requested_at', 'timeout_at', 'fulfillment_order_item_id')))`;
      if (deps.length > 0) stop = true;
      console.log('② 지울 칼럼에 기대는 뷰(없어야 한다):', deps.length === 0 ? '없음' : deps);

      const [mig] = await tx`
        SELECT COUNT(*)::int AS applied, MAX(created_at)::bigint AS last_when FROM drizzle.__drizzle_migrations`;
      const journalPath =
        process.env.JOURNAL_PATH ||
        [
          path.resolve(process.cwd(), 'apps/core/drizzle/meta/_journal.json'),
          path.resolve(process.cwd(), '../../../apps/core/drizzle/meta/_journal.json'),
        ].find((p) => fs.existsSync(p));
      if (!journalPath || !fs.existsSync(journalPath)) {
        stop = true;
        console.log('③ ✗ journal 을 못 찾았다 — JOURNAL_PATH 로 지정(대기 마이그를 판정할 수 없다)');
      } else {
        const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
        const pending = journal.entries.filter((e) => e.when > Number(mig.last_when)).map((e) => e.tag);
        console.log(`③ journal ${journal.entries.length} · 적용 ${mig.applied} · 대기 중 마이그:`, pending);
        if (remaining === 0) {
          if (pending.length > 0) stop = true;
          console.log(`   ${pending.length === 0 ? '✓' : '✗'} 적용 뒤에는 대기 0 이어야 한다`);
        } else if (pending.length === 1 && pending[0] === CONTRACT_TAG) {
          console.log('   ✓ 대기 마이그는 contract 하나뿐');
        } else {
          stop = true;
          console.log(`   ✗ 대기가 ${CONTRACT_TAG} 하나가 아니다 — 남의 마이그가 섞였다. 멈추고 사람에게`);
        }
      }
    });
    if (stop) process.exitCode = 1;
  } finally {
    await sql.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
