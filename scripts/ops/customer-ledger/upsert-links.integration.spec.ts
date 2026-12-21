import { randomBytes, randomUUID } from 'crypto';
import * as postgres from 'postgres';
import type { LedgerLink } from './ledger-link-rules';
import { upsertLinks } from './upsert-links';

/** 실행: DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand scripts/ops/customer-ledger/upsert-links.integration */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 이 스펙만의 고객 코드 — 실려 있는 코드와 겹치지 않게 무작위로 짓는다. */
const randomCode = (): string => `C-${[...randomBytes(12)].map((byte) => BASE32[byte % 32]).join('')}`;

describeIfDb('upsertLinks (실 Postgres)', () => {
  jest.setTimeout(60_000);
  // 이 스펙만의 회원 id — UUID 모양이고 앞 여덟 글자가 같다. 자기 줄만 지운다.
  const tag = randomUUID().slice(0, 8);
  const user = (n: number): string => `${tag}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const [codeA, codeB, codeC] = [randomCode(), randomCode(), randomCode()];
  const link = (customerCode: string, n: number): LedgerLink => ({ customerCode, userId: user(n) });
  let sql: postgres.Sql;
  const read = () => sql<{ user_id: string; customer_code: string }[]>`
    select user_id, customer_code from ledger_customer_links where user_id like ${`${tag}-%`} order by user_id`;
  const forgotten = async (): Promise<string[]> => {
    const rows = await sql<{ customer_code: string }[]>`
      select customer_code from ledger_forgotten_codes where customer_code in ${sql([codeA, codeB, codeC])} order by customer_code`;
    return rows.map((row) => row.customer_code);
  };
  // 자기 줄만 지운다 — 짝은 회원 id 의 태그로, 지울 코드는 이 스펙의 코드로, 과거 줄은 줄 번호의 태그로.
  const clear = async () => {
    await sql`delete from ledger_customer_links where user_id like ${`${tag}-%`}`;
    await sql`delete from ledger_forgotten_codes where customer_code in ${sql([codeA, codeB, codeC])}`;
    await sql`delete from ledger_import_lines where source_line_no like ${`${tag}-%`}`;
  };

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
  });
  beforeEach(async () => {
    await clear();
  });
  afterAll(async () => {
    await clear();
    await sql.end();
  });

  it('새 짝을 넣고, 다시 올리면 그대로다', async () => {
    const links = [link(codeA, 1), link(codeB, 2)];
    expect(await upsertLinks(sql, links)).toEqual({ upserted: 2, forgotten: 0 });
    const first = await read();
    expect(first).toEqual([
      { user_id: user(1), customer_code: codeA },
      { user_id: user(2), customer_code: codeB },
    ]);
    expect(await upsertLinks(sql, links)).toEqual({ upserted: 2, forgotten: 0 });
    expect(await read()).toEqual(first);
  });

  it('회원의 번호가 바뀌면 그 회원의 코드만 바뀐다', async () => {
    await upsertLinks(sql, [link(codeA, 1), link(codeB, 2)]);
    await upsertLinks(sql, [link(codeC, 1), link(codeB, 2)]);
    expect(await read()).toEqual([
      { user_id: user(1), customer_code: codeC },
      { user_id: user(2), customer_code: codeB },
    ]);
  });

  it('파일에 없는 회원의 짝은 그대로 둔다', async () => {
    await upsertLinks(sql, [link(codeA, 1), link(codeB, 2)]);
    await upsertLinks(sql, [link(codeC, 3)]);
    expect(await read()).toEqual([
      { user_id: user(1), customer_code: codeA },
      { user_id: user(2), customer_code: codeB },
      { user_id: user(3), customer_code: codeC },
    ]);
  });

  it('두 회원이 한 코드를 가리킬 수 있다', async () => {
    await upsertLinks(sql, [link(codeA, 1), link(codeA, 2)]);
    expect(await read()).toEqual([
      { user_id: user(1), customer_code: codeA },
      { user_id: user(2), customer_code: codeA },
    ]);
  });

  it('짝이 없으면 아무것도 하지 않는다', async () => {
    expect(await upsertLinks(sql, [])).toEqual({ upserted: 0, forgotten: 0 });
    expect(await read()).toEqual([]);
  });

  it('묶음이 넘어가도 한 트랜잭션이다 — 뒤 묶음이 실패하면 앞 묶음도 남지 않는다', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => link(codeA, i + 1));
    // 코드 칸은 not null 이다 — 둘째 묶음의 이 한 줄이 실패한다.
    // as: 타입이 막는 값(코드 없음)을 일부러 넣어 DB 가 거절하게 한다.
    const broken = { customerCode: null, userId: user(2000) } as unknown as LedgerLink;
    await expect(upsertLinks(sql, [...many, broken])).rejects.toThrow();
    expect(await read()).toEqual([]);
  });

  it('회원의 코드가 바뀌면 과거 줄도 짝도 없는 옛 코드를 지울 코드에 적는다', async () => {
    await upsertLinks(sql, [link(codeA, 1), link(codeB, 2)]);
    expect(await upsertLinks(sql, [link(codeC, 1), link(codeB, 2)])).toEqual({ upserted: 2, forgotten: 1 });
    expect(await forgotten()).toEqual([codeA]);
  });

  it('옛 코드를 다른 회원이 아직 가리키면 적지 않는다', async () => {
    await upsertLinks(sql, [link(codeA, 1), link(codeA, 2)]);
    expect(await upsertLinks(sql, [link(codeC, 1)])).toEqual({ upserted: 1, forgotten: 0 });
    expect(await forgotten()).toEqual([]);
  });

  it('옛 코드에 과거 줄이 있으면 적지 않는다 — 5년 규칙이 맡는다', async () => {
    const line = {
      source_line_no: `${tag}-1`,
      customer_code: codeA,
      order_no: `o-${tag}-1`,
      channel: 'market',
      ordered_on: '2026-12-01',
      product_name: '상품 1',
      qty: 1,
      amount: 1000,
    };
    await sql`insert into ledger_import_lines ${sql(line)}`;
    await upsertLinks(sql, [link(codeA, 1)]);
    expect(await upsertLinks(sql, [link(codeC, 1)])).toEqual({ upserted: 1, forgotten: 0 });
    expect(await forgotten()).toEqual([]);
  });

  it('코드가 그대로인 재실행은 아무 코드도 적지 않는다', async () => {
    const links = [link(codeA, 1), link(codeB, 2)];
    await upsertLinks(sql, links);
    expect(await upsertLinks(sql, links)).toEqual({ upserted: 2, forgotten: 0 });
    expect(await forgotten()).toEqual([]);
  });

  it('서로 다른 코드 5,000개도 한 번에 올라간다', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => link(randomCode(), i + 1));
    expect(await upsertLinks(sql, many)).toEqual({ upserted: 5000, forgotten: 0 });
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int as n from ledger_customer_links where user_id like ${`${tag}-%`}`;
    expect(n).toBe(5000);
  });

  it('짝 표를 잠근다 — 그 표를 고치던 다른 접속(영구 삭제 처리)이 끝나기를 기다린다', async () => {
    // 접속이 하나(max 1)라 begin 과 rollback 이 같은 접속으로 간다.
    const other = postgres(DATABASE_URL as string, { max: 1 });
    const watcher = postgres(DATABASE_URL as string, { max: 1 });
    try {
      const [{ pid }] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await other.unsafe('begin');
      // 지워지는 줄이 없어도 표에 쓰기 잠금이 걸린다.
      await other`delete from ledger_customer_links where user_id like ${`${tag}-%`}`;
      let done = false;
      const upload = upsertLinks(sql, [link(codeA, 1)]).then((result) => {
        done = true;
        return result;
      });
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i += 1) {
        const rows = await watcher`select 1 from pg_stat_activity where pid = ${pid} and wait_event_type = 'Lock'`;
        waiting = rows.length > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(waiting).toBe(true);
      expect(done).toBe(false);
      await other.unsafe('rollback');
      expect(await upload).toEqual({ upserted: 1, forgotten: 0 });
    } finally {
      // 위에서 실패해도 접속을 닫아 잠금을 놓는다.
      await other.end();
      await watcher.end();
    }
  });
});
