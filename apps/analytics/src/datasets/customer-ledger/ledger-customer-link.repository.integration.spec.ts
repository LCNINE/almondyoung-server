import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { analyticsSchema, ledgerCustomerLinks, ledgerForgottenCodes } from '../../schema';
import { LedgerCustomerLinkRepository } from './ledger-customer-link.repository';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --runInBand apps/analytics/src/datasets/customer-ledger/ledger-customer-link
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('LedgerCustomerLinkRepository (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const tag = randomUUID().slice(0, 8);
  const base = tag.toUpperCase().replace(/[^A-Z2-7]/g, 'A');
  /** 태그로 만든 코드 — 끝 글자만 다르다. */
  const codeOf = (suffix: string) => `C-${`${base}${suffix}`.padEnd(12, 'A')}`;
  const [codeA, codeB, codeC, codeD] = [codeOf('B'), codeOf('C'), codeOf('D'), codeOf('E')];
  const codes = [codeA, codeB, codeC, codeD];
  const userOf = (name: string) => `itest-${name}-${tag}`;
  const users = ['a1', 'b1', 'b2', 'c1', 'd1', 'd2', 'none'].map(userOf);

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;
  let repository: LedgerCustomerLinkRepository;

  beforeAll(() => {
    // 동시에 오는 삭제를 보려면 접속이 둘 이상이어야 한다.
    sql = postgres(DATABASE_URL as string, { max: 4 });
    db = drizzle(sql, { schema: analyticsSchema });
    // as: 저장소가 쓰는 것은 `run` 하나다 — DbService 전체(테넌트별 접속 등)를 세우지 않고 그 한 메서드만 흉내 낸다.
    const dbService = {
      db,
      run: <T>(fn: (t: unknown) => Promise<T>, tx?: unknown): Promise<T> =>
        tx ? fn(tx) : db.transaction((t) => fn(t)),
    } as unknown as DbService<typeof analyticsSchema>;
    repository = new LedgerCustomerLinkRepository(dbService);
  });

  afterAll(async () => {
    await db.delete(ledgerCustomerLinks).where(inArray(ledgerCustomerLinks.userId, users));
    await db.delete(ledgerForgottenCodes).where(inArray(ledgerForgottenCodes.customerCode, codes));
    await sql.end();
  });

  const link = (name: string, customerCode: string) =>
    db.insert(ledgerCustomerLinks).values({ userId: userOf(name), customerCode });
  const linksOf = (customerCode: string) =>
    db.select().from(ledgerCustomerLinks).where(eq(ledgerCustomerLinks.customerCode, customerCode));
  const forgottenOf = (customerCode: string) =>
    db.select().from(ledgerForgottenCodes).where(eq(ledgerForgottenCodes.customerCode, customerCode));

  it('혼자 쓰던 코드면 짝을 지우고 코드를 적는다', async () => {
    await link('a1', codeA);

    await expect(repository.forgetMember(userOf('a1'))).resolves.toEqual({ customerCode: codeA, forgotten: true });

    expect(await linksOf(codeA)).toHaveLength(0);
    expect(await forgottenOf(codeA)).toHaveLength(1);
  });

  it('같은 코드의 다른 회원이 남으면 코드는 적지 않는다', async () => {
    await link('b1', codeB);
    await link('b2', codeB);

    await expect(repository.forgetMember(userOf('b1'))).resolves.toEqual({ customerCode: codeB, forgotten: false });

    expect((await linksOf(codeB)).map((row) => row.userId)).toEqual([userOf('b2')]);
    expect(await forgottenOf(codeB)).toHaveLength(0);
  });

  it('남은 회원까지 지우면 그때 적는다', async () => {
    await expect(repository.forgetMember(userOf('b2'))).resolves.toEqual({ customerCode: codeB, forgotten: true });

    expect(await linksOf(codeB)).toHaveLength(0);
    expect(await forgottenOf(codeB)).toHaveLength(1);
  });

  it('짝이 없던 회원이면 아무것도 하지 않는다', async () => {
    await expect(repository.forgetMember(userOf('none'))).resolves.toEqual({ customerCode: null, forgotten: false });
  });

  it('같은 회원을 두 번 지워도 같다', async () => {
    const [before] = await forgottenOf(codeA);

    await expect(repository.forgetMember(userOf('a1'))).resolves.toEqual({ customerCode: null, forgotten: false });

    expect(await forgottenOf(codeA)).toEqual([before]);
  });

  it('다시 짝지어졌다가 또 지워지면 시각이 새로 적힌다', async () => {
    await link('c1', codeC);
    await repository.forgetMember(userOf('c1'));
    const past = new Date('2020-01-01T00:00:00Z');
    await db
      .update(ledgerForgottenCodes)
      .set({ forgottenAt: past })
      .where(eq(ledgerForgottenCodes.customerCode, codeC));
    await link('c1', codeC);

    await expect(repository.forgetMember(userOf('c1'))).resolves.toEqual({ customerCode: codeC, forgotten: true });

    const rows = await forgottenOf(codeC);
    expect(rows).toHaveLength(1);
    expect(rows[0].forgottenAt.getTime()).toBeGreaterThan(past.getTime());
  });

  it('같은 코드를 쓰던 두 회원의 삭제가 겹쳐도 코드는 적힌다', async () => {
    await link('d1', codeD);
    await link('d2', codeD);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let firstDone: () => void = () => undefined;
    const firstForgot = new Promise<void>((resolve) => (firstDone = resolve));

    // 첫 삭제는 끝내지 않은 채(커밋 전) 붙들어 두고, 그 사이에 둘째 삭제가 온다.
    const first = db.transaction(async (trx) => {
      const result = await repository.forgetMember(userOf('d1'), trx);
      firstDone();
      await held;
      return result;
    });
    await firstForgot;
    const second = repository.forgetMember(userOf('d2'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    const results = await Promise.all([first, second]);

    expect(results.map((result) => result.forgotten)).toEqual([false, true]);
    expect(await linksOf(codeD)).toHaveLength(0);
    expect(await forgottenOf(codeD)).toHaveLength(1);
  });
});
