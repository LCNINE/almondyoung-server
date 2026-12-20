/**
 * 고객 장부 질의 전용 읽기 계정(`ledger_reader`)을 analytics DB 에 만든다. 여러 번 돌려도 된다.
 *
 * 계정이 읽을 수 있는 것은 뷰 `ledger_lines_v` 하나다. 쿼리 시간 10초·접속 2개·읽기 전용·병렬 끔이 계정에 걸린다.
 * 비밀번호는 환경변수 `LEDGER_READER_PASSWORD` 로 준다(16자 이상). 화면에 찍지 않는다.
 * 같은 값을 analytics 의 `LEDGER_READER_DATABASE_URL` 에 넣어야 계산기가 켜진다 — README «계산기 켜는 법».
 *
 * 접속: `ANALYTICS_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.Db` 로 analytics DB 에 붙는다.
 * 계정을 만들 수 있는 사용자여야 한다.
 *
 * 사용법:
 *   LEDGER_READER_PASSWORD=… npx tsx scripts/ops/customer-ledger/create-reader-role.ts            # 무엇을 할지만 보인다
 *   LEDGER_READER_PASSWORD=… npx tsx scripts/ops/customer-ledger/create-reader-role.ts --apply    # 만든다
 */
import postgres from 'postgres';
import { LEDGER_READER_ROLE, readerRoleStatements } from './reader-role.sql';

const APPLY = process.argv.includes('--apply');

async function connect(): Promise<postgres.Sql> {
  const url = process.env.ANALYTICS_DATABASE_URL;
  if (url) return postgres(url, { max: 1, connect_timeout: 20, onnotice: () => undefined });
  try {
    const { Resource } = await import('sst');
    const db: unknown = Reflect.get(Resource, 'Db');
    const conn = (key: string) => (typeof db === 'object' && db !== null ? Reflect.get(db, key) : undefined);
    const host = conn('host');
    const port = conn('port');
    const username = conn('username');
    const password = conn('password');
    if (typeof host === 'string' && typeof username === 'string' && typeof password === 'string') {
      return postgres({ host, port: Number(port), username, password, database: 'analytics', ssl: 'require', max: 1, connect_timeout: 20, onnotice: () => undefined });
    }
  } catch {
    // sst shell 밖 — 아래에서 알린다.
  }
  throw new Error('analytics 접속 정보가 없다 — ANALYTICS_DATABASE_URL 이나 sst shell 로 실행할 것');
}

async function main(): Promise<void> {
  const password = process.env.LEDGER_READER_PASSWORD ?? '';
  if (password.length < 16) throw new Error('LEDGER_READER_PASSWORD 를 16자 이상으로 줄 것');
  const sql = await connect();
  try {
    const [{ db, me, host }] = await sql<{ db: string; me: string; host: string | null }[]>`
      select current_database() as db, current_user as me, host(inet_server_addr()) as host`;
    const statements = readerRoleStatements(db, password);
    const [{ exists }] = await sql<{ exists: boolean }[]>`select exists (select 1 from pg_roles where rolname = ${LEDGER_READER_ROLE}) as exists`;
    console.log(`대상 DB ${db} (서버 ${host ?? '로컬 소켓'}, 접속 사용자 ${me}) · 계정 ${LEDGER_READER_ROLE} ${exists ? '이미 있음 — 설정·비밀번호를 다시 적는다' : '없음 — 새로 만든다'} · 문장 ${statements.length}개`);
    if (!APPLY) {
      console.log('조회만 했다. 만들려면 --apply');
      return;
    }
    for (const statement of statements) await sql.unsafe(statement);
    console.log('끝. 같은 비밀번호로 LEDGER_READER_DATABASE_URL 을 넣을 것.');
  } finally {
    await sql.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
