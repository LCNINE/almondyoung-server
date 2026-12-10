import { CustomerPurchaseListManager, type CustomerPurchaseListQuery } from './customer-purchase-list.manager';
import type { RosterEntry } from './clients/customer-roster.client';
import type { CustomerOrderRow } from './domain/customer-purchase-metrics';

const roster: RosterEntry[] = [
  { userId: 'u1', loginId: 'alpha', username: '김하나', phoneNumber: '010-1111-1111', marketingConsent: true },
  { userId: 'u2', loginId: 'bravo', username: '이둘', phoneNumber: null, marketingConsent: false },
  { userId: 'u3', loginId: 'charlie', username: '박셋', phoneNumber: '010-3333-3333', marketingConsent: true },
  { userId: 'u4', loginId: 'delta', username: '최넷', phoneNumber: null, marketingConsent: true },
];
const order = (customerId: string, orderedOnKst: string, originalAmount: number, refundedAmount = 0): CustomerOrderRow => ({
  customerId,
  orderedOnKst,
  originalAmount,
  refundedAmount,
});
const orders: CustomerOrderRow[] = [
  order('u1', '2026-01-01', 30000),
  order('u1', '2026-01-21', 10000),
  order('u2', '2026-01-10', 20000, 5000),
  order('u3', '2026-01-15', 15000),
  // 명단에 없는 고객(휴면·탈퇴) — 목록에서 빠진다.
  order('u9', '2026-01-05', 99000),
];

function makeManager(options: { roster?: RosterEntry[] | Error; orders?: CustomerOrderRow[] } = {}) {
  const rosterClient = {
    fetchRoster: jest.fn(() =>
      options.roster instanceof Error ? Promise.reject(options.roster) : Promise.resolve(options.roster ?? roster),
    ),
  };
  const reader = {
    loadOrderRows: jest.fn().mockResolvedValue(options.orders ?? orders),
    loadOrderRowsFor: jest.fn((userId: string) => Promise.resolve((options.orders ?? orders).filter((o) => o.customerId === userId))),
  };
  const manager = new CustomerPurchaseListManager(reader as never, rosterClient as never);
  return { manager, rosterClient, reader };
}

const list = (manager: CustomerPurchaseListManager, query: Partial<CustomerPurchaseListQuery> = {}, canSearchName = true) =>
  manager.list({ page: 1, limit: 50, sort: 'netAmount', order: 'desc', ...query }, { canSearchName });

describe('CustomerPurchaseListManager', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-01-31T03:00:00Z')));
  afterEach(() => jest.useRealTimers());

  it('lists only buyers on the active roster, joined with their contact fields', async () => {
    const { manager } = makeManager();

    const result = await list(manager);

    expect(result.total).toBe(3);
    expect(result.data.map((row) => row.userId)).toEqual(['u1', 'u2', 'u3']);
    expect(result.data[0]).toMatchObject({ loginId: 'alpha', username: '김하나', netAmount: 40000, orderCount: 2 });
  });

  it('sorts ascending and breaks ties by user id', async () => {
    const { manager } = makeManager({ orders: [order('u3', '2026-01-01', 10000), order('u1', '2026-01-01', 10000), order('u2', '2026-01-01', 5000)] });

    const asc = await list(manager, { order: 'asc' });
    const desc = await list(manager, { order: 'desc' });

    expect(asc.data.map((row) => row.userId)).toEqual(['u2', 'u1', 'u3']);
    expect(desc.data.map((row) => row.userId)).toEqual(['u1', 'u3', 'u2']);
  });

  it('puts customers without a repurchase cycle last whichever way it sorts', async () => {
    const { manager } = makeManager();

    const asc = await list(manager, { sort: 'averageRepurchaseCycleDays', order: 'asc' });
    const desc = await list(manager, { sort: 'averageRepurchaseCycleDays', order: 'desc' });

    expect(asc.data[0].userId).toBe('u1');
    expect(desc.data[0].userId).toBe('u1');
  });

  it('filters by net amount, order count, repeat and days since the last purchase', async () => {
    const { manager } = makeManager();

    expect((await list(manager, { minNet: 15000, maxNet: 20000 })).data.map((r) => r.userId)).toEqual(['u2', 'u3']);
    expect((await list(manager, { minOrders: 2 })).data.map((r) => r.userId)).toEqual(['u1']);
    expect((await list(manager, { repeat: false })).data.map((r) => r.userId)).toEqual(['u2', 'u3']);
    // 오늘(KST) 2026-01-31: u1 10일, u3 16일, u2 21일 전.
    expect((await list(manager, { minDaysSince: 15, maxDaysSince: 20 })).data.map((r) => r.userId)).toEqual(['u3']);
  });

  it('keeps only customers who agreed to marketing when asked', async () => {
    const { manager } = makeManager();

    expect((await list(manager, { marketingOnly: true })).data.map((r) => r.userId)).toEqual(['u1', 'u3']);
  });

  it('searches the login id always but the name only for viewers allowed to see names', async () => {
    const { manager } = makeManager();

    expect((await list(manager, { q: 'rav' })).data.map((r) => r.userId)).toEqual(['u2']);
    expect((await list(manager, { q: '박셋' }, true)).data.map((r) => r.userId)).toEqual(['u3']);
    expect((await list(manager, { q: '박셋' }, false)).data).toEqual([]);
  });

  it('pages the sorted rows', async () => {
    const { manager } = makeManager();

    const second = await list(manager, { page: 2, limit: 2 });

    expect(second).toMatchObject({ total: 3, page: 2, limit: 2 });
    expect(second.data.map((r) => r.userId)).toEqual(['u3']);
  });

  it('asks user-service for the roster on every request so consent changes show at once', async () => {
    const { manager, rosterClient } = makeManager();

    await list(manager);
    await list(manager, { marketingOnly: true });

    expect(rosterClient.fetchRoster).toHaveBeenCalledTimes(2);
  });

  it('exports every matching row without paging', async () => {
    const { manager } = makeManager();

    const rows = await manager.exportRows({ sort: 'netAmount', order: 'desc', marketingOnly: true }, { canSearchName: true });

    expect(rows.map((r) => r.userId)).toEqual(['u1', 'u3']);
  });

  it('returns one customer metrics without reading the roster, or null without purchases', async () => {
    const { manager, rosterClient } = makeManager();

    await expect(manager.detail('u2')).resolves.toMatchObject({ userId: 'u2', grossAmount: 20000, refundedAmount: 5000, netAmount: 15000 });
    await expect(manager.detail('u4')).resolves.toBeNull();
    expect(rosterClient.fetchRoster).not.toHaveBeenCalled();
  });

  it('summarizes every buyer including those not on the roster', async () => {
    const { manager } = makeManager();

    await expect(manager.summary()).resolves.toMatchObject({ buyers: 4, repeatBuyers: 1, netAmount: 169000, orderCount: 5 });
  });

  it('lets a roster failure surface instead of answering with an empty list', async () => {
    const { manager } = makeManager({ roster: new Error('roster down') });

    await expect(list(manager)).rejects.toThrow('roster down');
  });
});
