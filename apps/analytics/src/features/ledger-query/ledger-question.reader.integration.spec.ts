import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { NotFoundError } from '@app/shared';
import { analyticsSchema, ledgerQueries } from '../../schema';
import { LEDGER_QUESTION_LIST_LIMIT, LedgerQuestionReader } from './ledger-question.reader';
import { LedgerQuestionRepository } from './read-model/ledger-question.repository';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --runInBand --testPathPattern="features/ledger-query/ledger-question.reader.integration"
 *
 * 스위트마다 새 사용자 id 둘로 적고, 끝나면 그 둘의 줄만 지운다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('LedgerQuestionReader (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const tag = randomUUID().slice(0, 8);
  const me = `itest-ledger-me-${tag}`;
  const other = `itest-ledger-other-${tag}`;
  const spec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;
  let repository: LedgerQuestionRepository;
  let reader: LedgerQuestionReader;

  /** n 분 뒤에 적힌 줄. 새것부터의 순서를 시각으로 정한다. */
  const row = (userId: string, minute: number, over: Partial<typeof ledgerQueries.$inferInsert> = {}) => ({
    userId,
    question: `질문 ${minute}`,
    status: 'ok',
    spec,
    detail: null,
    model: 'itest-model',
    retryOf: null,
    createdAt: new Date(Date.UTC(2030, 0, 1, 0, minute)),
    ...over,
  });

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: analyticsSchema });
    const dbService = { db } as unknown as DbService<typeof analyticsSchema>;
    repository = new LedgerQuestionRepository(dbService);
    reader = new LedgerQuestionReader(repository);

    const mine = Array.from({ length: LEDGER_QUESTION_LIST_LIMIT + 2 }, (_, i) => row(me, i));
    await db.insert(ledgerQueries).values([
      ...mine,
      row(me, 100, { status: 'invalid', detail: '틀린 명세' }),
      row(me, 101, { status: 'cannot', spec: null, detail: '장부에 없습니다' }),
      row(me, 102, { spec: null }),
      row(other, 200),
    ]);
  });

  afterAll(async () => {
    await db.delete(ledgerQueries).where(inArray(ledgerQueries.userId, [me, other]));
    await sql.end();
  });

  it('목록은 내 ok 만, 새것부터, 한도까지', async () => {
    const list = await reader.list(me);
    expect(list).toHaveLength(LEDGER_QUESTION_LIST_LIMIT);
    expect(list.map((item) => item.question)).toEqual(
      Array.from({ length: LEDGER_QUESTION_LIST_LIMIT }, (_, i) => `질문 ${LEDGER_QUESTION_LIST_LIMIT + 1 - i}`),
    );
    expect(list[0]).toEqual({
      id: expect.any(String),
      question: `질문 ${LEDGER_QUESTION_LIST_LIMIT + 1}`,
      spec,
      createdAt: new Date(Date.UTC(2030, 0, 1, 0, LEDGER_QUESTION_LIST_LIMIT + 1)).toISOString(),
    });
  });

  it('하나 읽기는 상태와 무관하게 내 것을 준다', async () => {
    const [cannot] = await db
      .select({ id: ledgerQueries.id })
      .from(ledgerQueries)
      .where(and(eq(ledgerQueries.userId, me), eq(ledgerQueries.status, 'cannot')));
    await expect(reader.get(me, cannot.id)).resolves.toEqual({
      id: cannot.id,
      question: '질문 101',
      status: 'cannot',
      spec: null,
      detail: '장부에 없습니다',
    });
  });

  it('남의 id 나 없는 id 로 하나 읽기는 NotFoundError', async () => {
    const [theirs] = await db.select({ id: ledgerQueries.id }).from(ledgerQueries).where(eq(ledgerQueries.userId, other));
    await expect(reader.get(me, theirs.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(reader.get(me, randomUUID())).rejects.toBeInstanceOf(NotFoundError);
  });

  it('deleteByUser 뒤 그 사람 줄은 0 이고 남의 줄은 남는다', async () => {
    await repository.deleteByUser(me);
    expect(await db.select().from(ledgerQueries).where(eq(ledgerQueries.userId, me))).toHaveLength(0);
    expect(await db.select().from(ledgerQueries).where(eq(ledgerQueries.userId, other))).toHaveLength(1);
  });
});
