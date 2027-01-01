import { DbService } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { channelAdapterSchema, marketStockItems, marketUnsettledOrderLines, wmsOrderMappings } from '../../schema';
import { planMarketStock, type SendCause } from './market-stock.plan';
import { MarketStockRepository } from './market-stock.repository';

/**
 * 실행: 마이그레이션이 끝난 새 DB 에
 * `DATABASE_URL=… npx jest --runInBand apps/channel-adapter/src/services/market-stock/market-stock.repository.integration.spec.ts`
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('MarketStockRepository (PostgreSQL integration)', () => {
  jest.setTimeout(60_000);
  let dbService: DbService<typeof channelAdapterSchema>;
  let repo: MarketStockRepository;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL as string }, channelAdapterSchema);
    repo = new MarketStockRepository(dbService);
  });
  beforeEach(async () => {
    for (const channel of ['naver', 'coupang'] as const) {
      await dbService.db.delete(marketUnsettledOrderLines).where(eq(marketUnsettledOrderLines.channel, channel));
      await dbService.db.delete(marketStockItems).where(eq(marketStockItems.channel, channel));
      await dbService.db.delete(wmsOrderMappings).where(eq(wmsOrderMappings.salesChannel, channel));
    }
  });
  afterAll(async () => {
    await dbService.onApplicationShutdown();
  });

  const firstSeenAt = async (externalOrderId: string, channelItemId: string) => {
    const [row] = await dbService.db
      .select({ at: marketUnsettledOrderLines.firstSeenAt })
      .from(marketUnsettledOrderLines)
      .where(
        and(
          eq(marketUnsettledOrderLines.externalOrderId, externalOrderId),
          eq(marketUnsettledOrderLines.channelItemId, channelItemId),
        ),
      );
    return row.at;
  };

  it('줄을 다시 쓰면 빠진 줄은 지우고 수량을 바꾸되 처음 본 시각은 그대로 둔다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [
      { channelItemId: 'a', quantity: 3 },
      { channelItemId: 'b', quantity: 1 },
    ]);
    const before = await firstSeenAt('o1', 'a');

    await repo.replaceUnsettled('naver', 'o1', [
      { channelItemId: 'a', quantity: 2 },
      { channelItemId: 'c', quantity: 4 },
    ]);

    const lines = (await repo.unsettledLines('naver')).get('o1');
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(
      expect.arrayContaining([
        { channelItemId: 'a', quantity: 2 },
        { channelItemId: 'c', quantity: 4 },
      ]),
    );
    expect(await firstSeenAt('o1', 'a')).toEqual(before);
  });

  it('빈 줄로 다시 쓰면 그 주문만 지운다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [{ channelItemId: 'a', quantity: 3 }]);
    await repo.replaceUnsettled('naver', 'o2', [{ channelItemId: 'a', quantity: 1 }]);
    await repo.replaceUnsettled('coupang', 'o1', [{ channelItemId: 'a', quantity: 9 }]);

    await repo.replaceUnsettled('naver', 'o1', []);

    expect([...(await repo.unsettledLines('naver')).keys()]).toEqual(['o2']);
    expect([...(await repo.unsettledLines('coupang')).keys()]).toEqual(['o1']);
  });

  it('주문번호를 주면 그 주문만 돌려주고, 빈 목록이면 아무것도 돌려주지 않는다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [{ channelItemId: 'a', quantity: 3 }]);
    await repo.replaceUnsettled('naver', 'o2', [{ channelItemId: 'a', quantity: 1 }]);

    expect([...(await repo.unsettledLines('naver', ['o2', 'o3'])).keys()]).toEqual(['o2']);
    expect((await repo.unsettledLines('naver', [])).size).toBe(0);
  });

  it('deleteUnsettled 는 그 채널의 그 주문만 지운다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [{ channelItemId: 'a', quantity: 3 }]);
    await repo.replaceUnsettled('naver', 'o2', [{ channelItemId: 'a', quantity: 1 }]);
    await repo.replaceUnsettled('coupang', 'o1', [{ channelItemId: 'a', quantity: 9 }]);

    await repo.deleteUnsettled('naver', ['o1']);
    await repo.deleteUnsettled('coupang', []);

    expect([...(await repo.unsettledLines('naver')).keys()]).toEqual(['o2']);
    expect([...(await repo.unsettledLines('coupang')).keys()]).toEqual(['o1']);
  });

  it('allUnsettled 는 채널과 상품마다 여러 주문의 수량을 합친다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [{ channelItemId: 'a', quantity: 3 }]);
    await repo.replaceUnsettled('naver', 'o2', [{ channelItemId: 'a', quantity: 2 }]);
    await repo.replaceUnsettled('coupang', 'o1', [{ channelItemId: 'a', quantity: 4 }]);

    const all = await repo.allUnsettled();

    expect(all).toHaveLength(2);
    expect(all).toEqual(
      expect.arrayContaining([
        { channelCode: 'naver', channelItemId: 'a', quantity: 5 },
        { channelCode: 'coupang', channelItemId: 'a', quantity: 4 },
      ]),
    );
  });

  it('unsettledOrderIdsSeenBefore 는 그 전에 처음 본 주문번호를 한 번씩 돌려준다', async () => {
    await repo.replaceUnsettled('naver', 'o1', [
      { channelItemId: 'a', quantity: 3 },
      { channelItemId: 'b', quantity: 1 },
    ]);

    expect(await repo.unsettledOrderIdsSeenBefore('naver', new Date(Date.now() + 60_000))).toEqual(['o1']);
    expect(await repo.unsettledOrderIdsSeenBefore('naver', new Date(Date.now() - 60_000))).toEqual([]);
  });

  it('collectedOrderIds 는 우리 매핑이 있는 주문만 돌려준다', async () => {
    await dbService.db.insert(wmsOrderMappings).values({
      salesChannel: 'naver',
      channelOrderId: 'o1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });

    expect(await repo.collectedOrderIds('naver', ['o1', 'o2'])).toEqual(new Set(['o1']));
    expect(await repo.collectedOrderIds('coupang', ['o1'])).toEqual(new Set());
    expect(await repo.collectedOrderIds('naver', [])).toEqual(new Set());
  });

  it('원상품번호·다시 보낼 표시·보낼 값은 서로의 칸을 지우지 않는다', async () => {
    const at = new Date('2026-12-31T01:00:00.000Z');
    await repo.rememberParents('naver', new Map([['a', 'p1']]));
    await repo.requestResend('naver', ['a', 'a', 'b'], at);
    await repo.savePlan('naver', [{ channelItemId: 'a', quantity: 4, cause: 'changed' }], at);
    await repo.rememberParents('naver', new Map([['b', 'p2']]));

    const items = await repo.items('naver');

    expect(items.get('a')).toMatchObject({
      parentProductId: 'p1',
      resendRequestedAt: at,
      plannedQuantity: 4,
      plannedCause: 'changed',
      plannedAt: at,
      lastSentQuantity: null,
      failureCount: 0,
    });
    expect(items.get('b')).toMatchObject({ parentProductId: 'p2', resendRequestedAt: at, plannedQuantity: null });
    expect((await repo.items('coupang')).size).toBe(0);
  });

  it('같은 보낼 값이면 행을 다시 쓰지 않는다', async () => {
    const first = new Date('2026-12-31T01:00:00.000Z');
    const second = new Date('2026-12-31T01:01:00.000Z');
    await repo.savePlan(
      'naver',
      [
        { channelItemId: 'a', quantity: 4, cause: 'changed' },
        { channelItemId: 'b', quantity: 0, cause: 'zero' },
      ],
      first,
    );

    await repo.savePlan(
      'naver',
      [
        { channelItemId: 'a', quantity: 4, cause: 'changed' },
        { channelItemId: 'b', quantity: 7, cause: 'changed' },
      ],
      second,
    );

    const items = await repo.items('naver');
    expect(items.get('a')).toMatchObject({ plannedAt: first, updatedAt: first });
    expect(items.get('b')).toMatchObject({ plannedQuantity: 7, plannedAt: second, updatedAt: second });
  });

  it('수집과 크론이 같은 상품들을 서로 다른 순서로 동시에 써도 교착하지 않는다', async () => {
    const ids = Array.from({ length: 800 }, (_, index) => `item-${String(index).padStart(4, '0')}`);
    const reversed = [...ids].reverse();
    await repo.requestResend('naver', ids, new Date());

    for (let round = 0; round < 15; round++) {
      await Promise.all([
        repo.requestResend('naver', ids, new Date()),
        repo.savePlan(
          'naver',
          reversed.map((channelItemId) => ({ channelItemId, quantity: round, cause: 'changed' })),
          new Date(),
        ),
        repo.rememberParents('naver', new Map(reversed.map((id) => [id, `p${round}`]))),
      ]);
    }

    expect((await repo.items('naver')).get('item-0000')).toMatchObject({ plannedQuantity: 14, parentProductId: 'p14' });
  });

  const older = new Date('2026-12-31T01:00:00.000Z');
  const readAt = new Date('2026-12-31T01:01:00.000Z');
  const sentAt = new Date('2026-12-31T01:01:05.000Z');
  const newer = new Date('2026-12-31T01:01:30.000Z');
  const retryAt = new Date('2026-12-31T01:10:00.000Z');
  const failure = (channelItemId: string) => ({
    channelItemId,
    error: 'boom',
    failureCount: 2,
    nextAttemptAt: retryAt,
  });
  const noFailure = { failureCount: 0, lastError: null, nextAttemptAt: null };

  it('markSent 는 읽은 때까지의 표시만 비우고 그 뒤에 선 표시는 남긴다', async () => {
    await repo.requestResend('naver', ['old'], older);
    await repo.requestResend('naver', ['same'], readAt);
    await repo.requestResend('naver', ['new'], newer);

    await repo.markSent(
      'naver',
      ['old', 'same', 'new', 'unseen'].map((channelItemId) => ({ channelItemId, quantity: 3 })),
      { readAt, sentAt },
    );

    const items = await repo.items('naver');
    const sent = { lastSentQuantity: 3, lastSentAt: sentAt };
    expect(items.get('old')).toMatchObject({ ...sent, resendRequestedAt: null });
    expect(items.get('same')).toMatchObject({ ...sent, resendRequestedAt: null });
    expect(items.get('new')).toMatchObject({ ...sent, resendRequestedAt: newer });
    expect(items.get('unseen')).toMatchObject({ ...sent, resendRequestedAt: null });
  });

  it('requestResend 를 옛 시각으로 다시 불러도 새 표시가 남는다', async () => {
    await repo.requestResend('naver', ['a'], newer);
    await repo.requestResend('naver', ['a'], older);

    expect((await repo.items('naver')).get('a')).toMatchObject({ resendRequestedAt: newer });
  });

  it('markFailed 는 실패 칸만 바꾸고 보낸 기록과 표시는 그대로 둔다', async () => {
    await repo.markSent('naver', [{ channelItemId: 'a', quantity: 3 }], { readAt, sentAt });
    await repo.requestResend('naver', ['a'], newer);

    await repo.markFailed('naver', [failure('a'), failure('unseen')]);

    const items = await repo.items('naver');
    const failed = { failureCount: 2, lastError: 'boom', nextAttemptAt: retryAt };
    expect(items.get('a')).toMatchObject({
      ...failed,
      lastSentQuantity: 3,
      lastSentAt: sentAt,
      resendRequestedAt: newer,
    });
    expect(items.get('unseen')).toMatchObject({ ...failed, lastSentQuantity: null });
  });

  it('markFailed 뒤 markSent 면 실패 칸이 빈다', async () => {
    await repo.markFailed('naver', [failure('a')]);

    await repo.markSent('naver', [{ channelItemId: 'a', quantity: 0 }], { readAt, sentAt });

    expect((await repo.items('naver')).get('a')).toMatchObject({ ...noFailure, lastSentQuantity: 0 });
  });

  it('failures 는 그 채널에서 실패한 상품만 돌려주고, clearFailures 는 고른 상품의 실패 칸만 비운다', async () => {
    await repo.markSent('naver', [{ channelItemId: 'a', quantity: 3 }], { readAt, sentAt });
    await repo.requestResend('naver', ['a'], newer);
    await repo.markFailed('naver', [failure('b'), failure('a')]);
    await repo.markFailed('coupang', [failure('a')]);

    expect(await repo.failures('naver')).toEqual([
      { channelItemId: 'a', error: 'boom' },
      { channelItemId: 'b', error: 'boom' },
    ]);

    await repo.clearFailures('naver', ['a']);
    await repo.clearFailures('naver', []);

    expect(await repo.failures('naver')).toEqual([{ channelItemId: 'b', error: 'boom' }]);
    expect(await repo.failures('coupang')).toEqual([{ channelItemId: 'a', error: 'boom' }]);
    expect((await repo.items('naver')).get('a')).toMatchObject({
      ...noFailure,
      lastSentQuantity: 3,
      resendRequestedAt: newer,
    });
  });

  it('collectedButUnknownLines 는 우리가 수집한 지 오래된 주문의 줄만 돌려준다', async () => {
    const mapping = (channelOrderId: string, createdAt: Date, last: number) => ({
      salesChannel: 'naver',
      channelOrderId,
      wmsOrderId: `11111111-1111-4111-8111-11111111111${last}`,
      createdAt,
    });
    await dbService.db.insert(wmsOrderMappings).values([mapping('stuck', older, 1), mapping('fresh', newer, 2)]);
    // 입금 대기나 미매핑 주문은 매핑이 없다 — 오래 남아도 정상이거나 다른 화면이 보인다.
    for (const order of ['stuck', 'fresh', 'not-collected']) {
      await repo.replaceUnsettled('naver', order, [{ channelItemId: 'a', quantity: 1 }]);
    }
    await repo.replaceUnsettled('coupang', 'stuck', [{ channelItemId: 'a', quantity: 1 }]);

    expect(await repo.collectedButUnknownLines('naver', readAt)).toEqual([
      { channelItemId: 'a', externalOrderId: 'stuck' },
    ]);
    expect(await repo.collectedButUnknownLines('coupang', readAt)).toEqual([]);
  });

  it('원상품번호가 바뀔 때만 실패 칸을 비운다', async () => {
    await repo.rememberParents('naver', new Map([['same', 'p1']]));
    await repo.markFailed('naver', [failure('same'), failure('learned')]);

    await repo.rememberParents(
      'naver',
      new Map([
        ['same', 'p1'],
        ['learned', 'p2'],
      ]),
    );

    const items = await repo.items('naver');
    expect(items.get('same')).toMatchObject({ failureCount: 2, lastError: 'boom', nextAttemptAt: retryAt });
    expect(items.get('learned')).toMatchObject({ ...noFailure, parentProductId: 'p2' });
  });

  it('보낼 수량이 바뀔 때만 실패 칸을 비운다 — 이유만 바뀌면 그대로 둔다', async () => {
    const save = (quantity: number, causes: { changed: SendCause; same: SendCause }, at: Date) =>
      repo.savePlan(
        'naver',
        [
          { channelItemId: 'changed', quantity, cause: causes.changed },
          { channelItemId: 'same', quantity: 5, cause: causes.same },
        ],
        at,
      );
    await save(5, { changed: 'changed', same: 'changed' }, older);
    await repo.markFailed('naver', [failure('changed'), failure('same')]);

    await save(0, { changed: 'zero', same: 'resend' }, newer);

    const items = await repo.items('naver');
    expect(items.get('changed')).toMatchObject({ ...noFailure, plannedQuantity: 0, plannedAt: newer });
    expect(items.get('same')).toMatchObject({
      plannedCause: 'resend',
      failureCount: 2,
      lastError: 'boom',
      nextAttemptAt: retryAt,
    });
  });

  it('실패 뒤 값이 바뀌었는데 이번 회차에 미뤄졌어도 다음 회차가 바로 보낸다', async () => {
    const planFor = async (quantity: number, now: Date) =>
      planMarketStock({
        targets: [{ channelItemId: 'a', quantity }],
        items: await repo.items('naver'),
        caughtUp: true,
        now,
      });
    await repo.savePlan('naver', await planFor(5, older), older);
    await repo.markFailed('naver', [failure('a')]);
    expect(await planFor(5, readAt)).toEqual([]);

    // 이 회차는 시간이 모자라 보내지 못했다 — 남긴 것은 보낼 값뿐이다.
    await repo.savePlan('naver', await planFor(0, readAt), readAt);

    expect(await planFor(0, newer)).toEqual([{ channelItemId: 'a', quantity: 0, cause: 'zero' }]);
  });

  it('빈 목록을 저장해도 오류가 없다', async () => {
    await repo.savePlan('naver', [], new Date());
    await repo.requestResend('naver', [], new Date());
    await repo.rememberParents('naver', new Map());
    await repo.markSent('naver', [], { readAt: new Date(), sentAt: new Date() });
    await repo.markFailed('naver', []);
    expect((await repo.items('naver')).size).toBe(0);
  });
});
