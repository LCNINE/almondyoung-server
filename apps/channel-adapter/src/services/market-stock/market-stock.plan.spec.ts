import { planMarketStock, settledFailures } from './market-stock.plan';

const NOW = new Date('2026-12-31T12:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

type Input = Parameters<typeof planMarketStock>[0];
type Item = Input['items'] extends ReadonlyMap<string, infer T> ? T : never;

const sent = (lastSentQuantity: number, hours: number, rest: Partial<Item> = {}): Item => ({
  lastSentQuantity,
  lastSentAt: hoursAgo(hours),
  resendRequestedAt: null,
  plannedQuantity: null,
  nextAttemptAt: null,
  ...rest,
});
const neverSent = (rest: Partial<Item>): Item => ({
  lastSentQuantity: null,
  lastSentAt: null,
  resendRequestedAt: null,
  plannedQuantity: null,
  nextAttemptAt: null,
  ...rest,
});

const plan = (targets: Record<string, number | null>, items: Record<string, Item> = {}, caughtUp = true) =>
  planMarketStock({
    targets: Object.entries(targets).map(([channelItemId, quantity]) => ({ channelItemId, quantity })),
    items: new Map(Object.entries(items)),
    caughtUp,
    now: NOW,
  });

describe('planMarketStock', () => {
  it('보낸 적 없는 상품은 따라잡은 뒤에 보낸다', () => {
    expect(plan({ a: 5 })).toEqual([{ channelItemId: 'a', quantity: 5, cause: 'changed' }]);
  });

  it('값이 바뀌면 보낸다', () => {
    expect(plan({ a: 4 }, { a: sent(5, 1) })).toEqual([{ channelItemId: 'a', quantity: 4, cause: 'changed' }]);
  });

  it('마지막으로 보낸 값과 같으면 보내지 않는다', () => {
    expect(plan({ a: 5, b: 0 }, { a: sent(5, 1), b: sent(0, 1) })).toEqual([]);
  });

  it('따라잡기 전에는 0 만 보낸다', () => {
    expect(plan({ a: 0, b: 5 }, {}, false)).toEqual([{ channelItemId: 'a', quantity: 0, cause: 'zero' }]);
  });

  it('마켓에서 취소가 들어온 품절 상품은 0 을 다시 보낸다 — 마켓이 재고를 스스로 되돌렸다', () => {
    const items = { a: sent(0, 1, { resendRequestedAt: hoursAgo(0.5) }) };

    expect(plan({ a: 0 }, items, false)).toEqual([{ channelItemId: 'a', quantity: 0, cause: 'zero' }]);
  });

  it('값이 같아도 표시가 있으면 다시 보낸다', () => {
    const items = { a: sent(5, 1, { resendRequestedAt: hoursAgo(0.5) }) };

    expect(plan({ a: 5 }, items)).toEqual([{ channelItemId: 'a', quantity: 5, cause: 'resend' }]);
  });

  it('하루가 지나면 같은 값도 다시 보낸다', () => {
    expect(plan({ a: 5, b: 0 }, { a: sent(5, 25), b: sent(0, 25) })).toEqual([
      { channelItemId: 'a', quantity: 5, cause: 'resend' },
      { channelItemId: 'b', quantity: 0, cause: 'resend' },
    ]);
  });

  it('«보내지 않음»은 0 이 아니라 건너뛰기다', () => {
    expect(plan({ a: null }, { a: sent(5, 25) })).toEqual([]);
  });

  it('실패한 값 그대로면 0 도 다음 시도 시각까지 기다린다', () => {
    const items = {
      later: neverSent({ plannedQuantity: 0, nextAttemptAt: hoursAgo(-1) }),
      due: neverSent({ plannedQuantity: 0, nextAttemptAt: hoursAgo(1) }),
    };

    expect(plan({ later: 0, due: 0 }, items).map((send) => send.channelItemId)).toEqual(['due']);
  });

  it('실패한 뒤 보낼 값이 바뀌면 기다리지 않는다', () => {
    const failed = sent(9, 1, { plannedQuantity: 5, nextAttemptAt: hoursAgo(-1) });

    expect(plan({ soldOut: 0, changed: 4 }, { soldOut: failed, changed: failed })).toEqual([
      { channelItemId: 'soldOut', quantity: 0, cause: 'zero' },
      { channelItemId: 'changed', quantity: 4, cause: 'changed' },
    ]);
  });

  it('품절 → 바뀐 값 → 다시 보낼 것 순이고, 같은 갈래에서는 오래 기다린 것부터다', () => {
    const targets = { resend: 5, changedRecent: 1, changedNever: 1, changedOld: 1, zero: 0 };
    const items = {
      resend: sent(5, 100),
      changedRecent: sent(2, 1),
      changedOld: sent(2, 50),
      zero: sent(3, 1),
    };

    expect(plan(targets, items).map((send) => send.channelItemId)).toEqual([
      'zero',
      'changedNever',
      'changedOld',
      'changedRecent',
      'resend',
    ]);
  });
});

describe('settledFailures', () => {
  const settled = (
    targets: Record<string, number | null>,
    items: Record<string, Item & { lastError: string | null }>,
  ) =>
    settledFailures({
      targets: Object.entries(targets).map(([channelItemId, quantity]) => ({ channelItemId, quantity })),
      items: new Map(Object.entries(items)),
      now: NOW,
    });
  const failed = (item: Item) => ({ ...item, lastError: '네이버 404' });

  it('리스팅이 없어졌거나 창고 품목 연결이 끊긴 상품의 실패는 끝났다 — 다시 보내지 않으므로 저절로 지워지지 않는다', () => {
    const items = { unlisted: failed(neverSent({})), unlinked: failed(sent(5, 1, { resendRequestedAt: NOW })) };

    expect(settled({ unlinked: null }, items)).toEqual(['unlisted', 'unlinked']);
  });

  it('마지막으로 보낸 수량으로 되돌아온 상품의 실패는 끝났다', () => {
    expect(settled({ a: 5 }, { a: failed(sent(5, 1, { plannedQuantity: 3 })) })).toEqual(['a']);
  });

  it('아직 보내야 하는 상품의 실패는 남긴다 — 다음 시도를 기다리는 중이거나 마켓에 닿았는지 모른다', () => {
    const items = {
      waiting: failed(neverSent({ plannedQuantity: 4, nextAttemptAt: hoursAgo(-1) })),
      unsure: failed(sent(5, 1, { resendRequestedAt: NOW })),
    };

    expect(settled({ waiting: 4, unsure: 5 }, items)).toEqual([]);
  });

  it('실패한 적 없는 상품은 고르지 않는다', () => {
    expect(settled({ a: null }, { a: { ...sent(5, 1), lastError: null } })).toEqual([]);
  });
});
