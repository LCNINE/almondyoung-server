/**
 * 고객 장부 줄 파일을 analytics 의 `ledger_import_lines` 에 싣는다.
 *
 * 줄 파일은 `local/prepare.py` 가 만든다 — 이름·번호는 들어 있지 않고 고객 코드만 있다.
 * 원본 줄 번호가 PK 라 같은 파일을 다시 올려도 줄이 늘지 않는다. 지우거나 고치는 일은 하지 않는다.
 * 줄 번호가 같은데 고객 코드·주문 번호가 이미 실린 것과 다르면(다른 대응표로 만든 파일) 아무것도 싣지 않고 끝낸다.
 *
 * 접속: `ANALYTICS_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.Db` 로 analytics DB 에 붙는다.
 *
 * 사용법:
 *   npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv>            # 조회만 (기본) — 무엇이 들어갈지 센다
 *   npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv> --apply    # 싣는다
 * 배포 환경에서는 deployments/lcnine/services 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/…`.
 */
import { readFileSync } from 'fs';
import postgres from 'postgres';
import { recomputeOrderFacts } from './order-facts';
import { parseLedgerCsv, planInsert, type LedgerLine, type StoredLine } from './ledger-line-rules';

const APPLY = process.argv.includes('--apply');
const FILE = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const CHUNK = 1000;

type Sql = postgres.Sql;

async function connect(): Promise<Sql> {
  const url = process.env.ANALYTICS_DATABASE_URL;
  if (url) return postgres(url, { max: 1, connect_timeout: 20 });
  try {
    const { Resource } = await import('sst');
    const db: unknown = Reflect.get(Resource, 'Db');
    const conn = (key: string) => (typeof db === 'object' && db !== null ? Reflect.get(db, key) : undefined);
    const host = conn('host');
    const port = conn('port');
    const username = conn('username');
    const password = conn('password');
    if (typeof host === 'string' && typeof username === 'string' && typeof password === 'string') {
      return postgres({ host, port: Number(port), username, password, database: 'analytics', ssl: 'require', max: 1, connect_timeout: 20 });
    }
  } catch {
    // sst shell 밖 — 아래에서 알린다.
  }
  throw new Error('analytics 접속 정보가 없다 — ANALYTICS_DATABASE_URL 이나 sst shell 로 실행할 것');
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

function countBy(lines: LedgerLine[], key: (line: LedgerLine) => string): string {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(key(line), (counts.get(key(line)) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, n]) => `${name} ${n.toLocaleString()}`)
    .join(' · ');
}

async function storedLines(sql: Sql, lines: LedgerLine[]): Promise<Map<string, StoredLine>> {
  const found = new Map<string, StoredLine>();
  for (const part of chunks(lines.map((line) => line.sourceLineNo))) {
    const rows = await sql<{ source_line_no: string; customer_code: string; order_no: string }[]>`
      select source_line_no, customer_code, order_no from ledger_import_lines where source_line_no in ${sql(part)}`;
    for (const row of rows) found.set(row.source_line_no, { customerCode: row.customer_code, orderNo: row.order_no });
  }
  return found;
}

async function main(): Promise<void> {
  if (!FILE) throw new Error('줄 파일 경로를 줄 것: load-lines.ts <lines.csv> [--apply]');
  const lines = parseLedgerCsv(readFileSync(FILE, 'utf8'));
  const sql = await connect();
  try {
    const { fresh, already, conflicts } = planInsert(lines, await storedLines(sql, lines));
    console.log(`파일 줄 ${lines.length.toLocaleString()} · 이미 있음 ${already.toLocaleString()} · 새로 넣을 줄 ${fresh.length.toLocaleString()}`);
    if (conflicts.length > 0) {
      throw new Error(
        `어긋난 줄 ${conflicts.length.toLocaleString()}개 — 줄 번호는 같은데 고객 코드나 주문 번호가 이미 실린 것과 다르다 (예: 줄 번호 ${conflicts[0].sourceLineNo}). ` +
          '다른 대응표로 만든 파일이거나 원본 줄 번호가 다시 매겨졌다. 싣지 않는다.',
      );
    }
    if (fresh.length > 0) {
      console.log(`  채널별: ${countBy(fresh, (line) => line.channel)}`);
      console.log(`  연도별: ${countBy(fresh, (line) => line.orderedOn.slice(0, 4))}`);
    }
    if (!APPLY) {
      console.log('조회만 했다. 실으려면 --apply');
      return;
    }
    let inserted = 0;
    for (const part of chunks(fresh)) {
      const rows = part.map((line) => ({
        source_line_no: line.sourceLineNo,
        customer_code: line.customerCode,
        order_no: line.orderNo,
        channel: line.channel,
        ordered_on: line.orderedOn,
        product_name: line.productName,
        qty: line.qty,
        amount: line.amount,
      }));
      const result = await sql`insert into ledger_import_lines ${sql(rows)} on conflict (source_line_no) do nothing`;
      inserted += result.count;
    }
    // 넣은 줄이 속한 주문의 «주문 전체 금액»·«첫 줄 표시» 를 다시 적는다(같은 주문에 줄이 더해졌을 수 있다).
    const touched = new Map(fresh.map((line) => [`${line.channel}\u0000${line.orderNo}`, { channel: line.channel, orderNo: line.orderNo }]));
    await recomputeOrderFacts(sql, [...touched.values()]);
    console.log(`다시 계산한 주문 ${touched.size.toLocaleString()}`);
    const [{ total }] = await sql<{ total: string }[]>`select count(*)::text as total from ledger_import_lines`;
    const [{ customers }] = await sql<{ customers: string }[]>`select count(distinct customer_key)::text as customers from ledger_lines_v`;
    console.log(`넣은 줄 ${inserted.toLocaleString()} · 표 전체 ${Number(total).toLocaleString()}줄 · 뷰의 고객 ${Number(customers).toLocaleString()}명`);
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
