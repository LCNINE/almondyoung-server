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
  const clear = () => sql`delete from ledger_customer_links where user_id like ${`${tag}-%`}`;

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
    expect(await upsertLinks(sql, links)).toBe(2);
    const first = await read();
    expect(first).toEqual([
      { user_id: user(1), customer_code: codeA },
      { user_id: user(2), customer_code: codeB },
    ]);
    expect(await upsertLinks(sql, links)).toBe(2);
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
    expect(await upsertLinks(sql, [])).toBe(0);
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

  it('넣는 코드에 영구 삭제 소비자와 같은 잠금을 잡는다 — 같은 코드의 삭제가 끝나기를 기다린다', async () => {
    // 다른 접속이 같은 키를 세션 잠금으로 쥔다 — 접속이 하나(max 1)라 쥔 접속이 그대로 푼다.
    const other = postgres(DATABASE_URL as string, { max: 1 });
    try {
      await other`select pg_advisory_lock(hashtext('ledger_customer_links'), hashtext(${codeA}))`;
      let done = false;
      const upload = upsertLinks(sql, [link(codeA, 1)]).then((count) => {
        done = true;
        return count;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(done).toBe(false);
      await other`select pg_advisory_unlock(hashtext('ledger_customer_links'), hashtext(${codeA}))`;
      expect(await upload).toBe(1);
    } finally {
      // 위에서 실패해도 접속을 닫아 잠금을 놓는다.
      await other.end();
    }
  });
});
