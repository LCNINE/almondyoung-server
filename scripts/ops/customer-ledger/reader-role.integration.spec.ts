import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { LEDGER_READER_ROLE, readerRoleStatements } from './reader-role.sql';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --runInBand --testPathPattern="reader-role.integration"
 *
 * 계정을 만들 수 있는 사용자로 붙어야 한다. 계정 이름이 고정이라 같은 DB 서버에서 병렬로 돌리지 않는다.
 *
 * 🔴 이 스펙은 그 DB 서버의 `ledger_reader` 비밀번호를 무작위 값으로 «바꾼다». 계산기가 켜진 서버에서 돌리면
 *    계산기가 접속하지 못한다 — 그래서 로컬 DB(localhost·127.0.0.1)가 아니면 돌지 않는다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const isLocal = (() => {
  try {
    return ['localhost', '127.0.0.1', '::1'].includes(new URL(DATABASE_URL ?? '').hostname);
  } catch {
    return false;
  }
})();
const describeIfDb = DATABASE_URL && isLocal ? describe : describe.skip;

describeIfDb('ledger_reader 계정 (실 Postgres)', () => {
  jest.setTimeout(60_000);
  const password = `itest-${randomUUID()}`;
  let admin: postgres.Sql;
  let reader: postgres.Sql;

  const apply = async () => {
    const [{ db }] = await admin<{ db: string }[]>`select current_database() as db`;
    for (const statement of readerRoleStatements(db, password)) await admin.unsafe(statement);
  };
  const codeOf = async (run: () => Promise<unknown>): Promise<string | undefined> => {
    try {
      await run();
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };

  beforeAll(async () => {
    admin = postgres(DATABASE_URL as string, { max: 1, onnotice: () => undefined });
    await apply();
    const url = new URL(DATABASE_URL as string);
    url.username = LEDGER_READER_ROLE;
    url.password = password;
    reader = postgres(url.toString(), { max: 1 });
  });

  afterAll(async () => {
    await reader.end();
    await admin.end();
  });

  it('뷰는 읽는다', async () => {
    const [{ n }] = await reader<{ n: string }[]>`select count(*)::text as n from ledger_lines_v`;
    expect(Number(n)).toBeGreaterThanOrEqual(0);
  });

  it('뷰 밖의 표는 못 읽는다', async () => {
    expect(await codeOf(() => reader`select 1 from fact_customer_orders limit 1`)).toBe('42501');
    expect(await codeOf(() => reader`select 1 from ledger_import_lines limit 1`)).toBe('42501');
    expect(await codeOf(() => reader`select 1 from ledger_customer_links limit 1`)).toBe('42501');
  });

  it('아무것도 못 쓴다', async () => {
    const insert = () => reader`insert into ledger_import_lines (source_line_no, customer_code, order_no, channel, ordered_on, product_name, qty, amount)
      values ('x', 'C-AAAAAAAAAAAA', 'o', 'market', '2024-01-01', 'p', 1, 1)`;
    expect(await codeOf(insert)).toBeDefined();
    expect(await codeOf(() => reader`create table ledger_reader_probe (x int)`)).toBeDefined();
    // 읽기 전용을 풀어도 권한이 없다.
    expect(
      await codeOf(() =>
        reader.begin(async (tx) => {
          await tx.unsafe('set local transaction_read_only = off');
          await tx.unsafe('create table ledger_reader_probe (x int)');
        }),
      ),
    ).toBe('42501');
  });

  it('제한이 계정에 걸려 있다', async () => {
    const show = async (name: string) => (await reader.unsafe(`show ${name}`))[0][name] as string;
    expect(await show('statement_timeout')).toBe('10s');
    expect(await show('default_transaction_read_only')).toBe('on');
    expect(await show('max_parallel_workers_per_gather')).toBe('0');
    expect(await show('enable_nestloop')).toBe('off');
    const [{ rolconnlimit }] = await admin<{ rolconnlimit: number }[]>`select rolconnlimit from pg_roles where rolname = ${LEDGER_READER_ROLE}`;
    expect(rolconnlimit).toBe(2);
  });

  it('높은 권한은 붙어 있지 않다 — 문장에 적지 않고 확인만 한다(관리형 Postgres 는 적는 것도 거절한다)', async () => {
    const [flags] = await admin<{ rolsuper: boolean; rolreplication: boolean; rolbypassrls: boolean; rolcreatedb: boolean; rolcreaterole: boolean }[]>`
      select rolsuper, rolreplication, rolbypassrls, rolcreatedb, rolcreaterole from pg_roles where rolname = ${LEDGER_READER_ROLE}`;
    expect(flags).toEqual({ rolsuper: false, rolreplication: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false });
  });

  it('다른 역할로 바꿔 탈 수 없다', async () => {
    const [{ me }] = await admin<{ me: string }[]>`select current_user as me`;
    expect(await codeOf(() => reader.unsafe(`set role "${me}"`))).toBeDefined();
  });

  it('다시 돌려도 같다', async () => {
    await expect(apply()).resolves.toBeUndefined();
  });

  it('비밀번호의 따옴표는 문장을 깨지 않는다', () => {
    const statements = readerRoleStatements('analytics', "a'b");
    expect(statements.some((s) => s.includes("'a''b'"))).toBe(true);
  });

  it('DB 이름은 식별자 모양만 받는다', () => {
    expect(() => readerRoleStatements('analytics; drop database x', 'pw')).toThrow();
  });
});
