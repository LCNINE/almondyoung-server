import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { listCandidateOrderIds, readOriginalOrderFacts } from '../../workflows/purchase-limit/read-order-facts';
import maintenance, { auditPurchaseLimit, backfillPurchaseLimit } from '../purchase-limit-maintenance';

jest.mock('../../workflows/purchase-limit/read-order-facts', () => ({
  listCandidateOrderIds: jest.fn(),
  readOriginalOrderFacts: jest.fn(),
}));
jest.mock('../../modules/purchase-limit', () => ({ PURCHASE_LIMIT_MODULE: 'purchaseLimit' }));

const through = new Date('2026-01-01T00:00:00.000Z');
const page = { through, batchSize: 100 };
const cursor = { id: 'order_1', createdAt: '2025-10-10T04:05:06.123456Z' };
const facts = {
  orderId: 'order_1',
  cartId: 'cart_1',
  masters: [{ masterId: 'M', quantity: 3 }],
  almondUserId: 'private-user',
  canceledAt: null,
  createdAt: through,
};
const matching = {
  order_id: 'order_1',
  cart_id: 'cart_1',
  master_id: 'M',
  quantity: 3,
  status: 'CONFIRMED',
  almond_user_id: 'private-user',
  release_reason: null,
};
const raw = jest.fn();
const info = jest.fn();
const upsertHistoricalOrder = jest.fn();
const releaseVerifiedFailedAttempt = jest.fn();
const lockCart = jest.fn();
const registry = {
  [ContainerRegistrationKeys.PG_CONNECTION]: { raw },
  [ContainerRegistrationKeys.LOGGER]: { info, warn: info },
  purchaseLimit: { upsertHistoricalOrder, releaseVerifiedFailedAttempt },
  [Modules.LOCKING]: { execute: lockCart },
};
const container = { resolve: (key: string) => registry[key] } as never;
const scan = jest.mocked(listCandidateOrderIds);
const read = jest.mocked(readOriginalOrderFacts);

beforeEach(() => {
  jest.resetAllMocks();
  scan.mockResolvedValue({ orderIds: ['order_1'], cursor });
  read.mockResolvedValue({ kind: 'eligible', facts });
  raw.mockResolvedValue({ rows: [] });
});

it('defaults to read-only and reports missing captures without logging the owner', async () => {
  await maintenance({ args: ['--through=' + through.toISOString()], container });
  expect(scan).toHaveBeenCalledWith(expect.objectContaining(page), container);
  expect(JSON.stringify(info.mock.calls)).toContain('missing');
  expect(JSON.stringify(info.mock.calls)).not.toContain('private-user');
  expect(await backfillPurchaseLimit({ ...page, apply: false }, container)).toMatchObject({ missing: 1, applied: 0 });
  expect(upsertHistoricalOrder).not.toHaveBeenCalled();
});

it.each([{}, { quantity: 2 }, { almond_user_id: null }, { status: 'RESERVED' }, { cart_id: 'other' }])(
  'compares full order facts %j',
  async (diff) => {
    raw.mockResolvedValue({ rows: [{ ...matching, ...diff }] });
    expect(await auditPurchaseLimit(page, container)).toMatchObject({
      scanned: 1,
      missing: 0,
      mismatched: Object.keys(diff).length ? 1 : 0,
      nextCursor: cursor,
    });
  },
);

it('counts only order-cancellation releases for canceled orders', async () => {
  read.mockResolvedValue({ kind: 'eligible', facts: { ...facts, canceledAt: through } });
  raw.mockResolvedValueOnce({ rows: [{ ...matching, status: 'RELEASED', release_reason: 'order_canceled' }] });
  expect(await auditPurchaseLimit(page, container)).toMatchObject({ already: 1 });
  raw.mockResolvedValueOnce({ rows: [matching] });
  expect(await auditPurchaseLimit(page, container)).toMatchObject({ mismatched: 1 });
});

it('requires opt-in before scanning and forwards a precise resume cursor and real outcomes', async () => {
  await expect(backfillPurchaseLimit({ ...page, apply: true }, container)).rejects.toThrow();
  expect(scan).not.toHaveBeenCalled();
  scan.mockResolvedValue({ orderIds: ['a', 'b', 'c', 'd', 'e'], cursor });
  read.mockResolvedValueOnce({ kind: 'excluded', reason: 'external' });
  read.mockResolvedValueOnce({ kind: 'unresolved', reason: 'mapping' });
  upsertHistoricalOrder
    .mockResolvedValueOnce('already')
    .mockResolvedValueOnce('applied')
    .mockResolvedValueOnce('conflict');
  const result = await backfillPurchaseLimit(
    { ...page, after: cursor, apply: true, confirm: 'backfill-purchase-limit' },
    container,
  );
  expect(scan).toHaveBeenCalledWith({ ...page, after: cursor }, container);
  expect(result).toMatchObject({ scanned: 5, already: 1, applied: 1, excluded: 1, unresolved: 2, cursor });
  expect(upsertHistoricalOrder).toHaveBeenCalledTimes(3);
});

it.each(['--batch-size=0', '--batch-size=1.2', '--batch-size=1001', '--after=bad', '--apply', '--mode=unknown'])(
  'rejects invalid or unsafe flags %s before querying',
  async (flag) => {
    await expect(maintenance({ args: ['--through=' + through.toISOString(), flag], container })).rejects.toThrow();
    expect(scan).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalled();
  },
);

it('reports old claims with no order as unresolved and offers no automatic release', async () => {
  raw.mockResolvedValue({
    rows: [{ cart_id: 'cart_1', attempt_id: 'run', claim_ids: ['plc_1'], created_at: cursor.createdAt }],
  });
  const args = ['--mode=reservations', '--through=' + through.toISOString()];
  await maintenance({ args, container });
  expect(JSON.stringify(info.mock.calls)).toContain('plc_1');
  await expect(maintenance({ args: [...args, '--apply'], container })).rejects.toThrow();
  expect(upsertHistoricalOrder).not.toHaveBeenCalled();
});

it('only repairs a proven order and passes the exact expected reservation to the locked writer', async () => {
  const args = [
    '--mode=repair',
    '--apply',
    '--confirm=repair-purchase-limit',
    '--order=order_1',
    '--cart=cart_1',
    '--attempt=run_1',
    '--claims=plc_1',
    '--expected=RESERVED',
  ];
  await expect(maintenance({ args, container })).rejects.toThrow();
  args.push('--evidence=INC-470');
  read.mockResolvedValueOnce({ kind: 'unresolved', reason: 'mapping' });
  await maintenance({ args, container });
  expect(upsertHistoricalOrder).not.toHaveBeenCalled();
  upsertHistoricalOrder.mockResolvedValue('applied');
  await maintenance({ args, container });
  expect(upsertHistoricalOrder).toHaveBeenCalledWith(facts, { attemptId: 'run_1', createdClaimIds: ['plc_1'] });
});

it('requires a scoped operator approval and passes the exact failed batch under the checkout lock', async () => {
  const args = [
    '--mode=release-failed',
    '--apply',
    '--confirm=release-failed-purchase-limit',
    '--cart=cart_1',
    '--attempt=run_1',
    '--claims=plc_1,plc_2',
    '--expected=RESERVED',
  ];
  await expect(maintenance({ args, container })).rejects.toThrow();
  expect(lockCart).not.toHaveBeenCalled();

  args.push('--evidence=INC-470');
  await expect(maintenance({ args: [...args, '--order=order_1'], container })).rejects.toThrow();
  expect(lockCart).not.toHaveBeenCalled();

  const signal = new AbortController().signal;
  lockCart.mockImplementation(async (_cart, action) => action(signal));
  releaseVerifiedFailedAttempt.mockResolvedValue('applied');
  await maintenance({ args, container });

  expect(lockCart).toHaveBeenCalledWith('cart_1', expect.any(Function), expect.any(Object));
  expect(releaseVerifiedFailedAttempt).toHaveBeenCalledWith(
    {
      cartId: 'cart_1',
      attemptId: 'run_1',
      createdClaimIds: ['plc_1', 'plc_2'],
    },
    signal,
  );
  expect(info).toHaveBeenCalledWith(expect.stringContaining('evidence=INC-470 outcome=applied'));
  expect(upsertHistoricalOrder).not.toHaveBeenCalled();
});

it.each([
  ['--through=2025-02-31T00:00:00Z'],
  ['--through=2025-10-10T04:05:06.123Z', '--after=' + JSON.stringify(cursor)],
  ['--through=' + through.toISOString(), '--batch-size=1e2'],
  ['--through=' + through.toISOString(), '--mode=backfill', '--mode=audit'],
])('rejects invalid calendar times, future cursors and ambiguous inputs %s', async (...args) => {
  await expect(maintenance({ args, container })).rejects.toThrow();
  expect(scan).not.toHaveBeenCalled();
});

it('aborts on writer errors without advancing past the failed order', async () => {
  scan.mockResolvedValue({ orderIds: ['a', 'b', 'c'], cursor });
  upsertHistoricalOrder.mockResolvedValueOnce('applied').mockRejectedValueOnce(new Error('db error'));
  await expect(
    backfillPurchaseLimit({ ...page, apply: true, confirm: 'backfill-purchase-limit' }, container),
  ).rejects.toThrow('db error');
  expect(read).toHaveBeenCalledTimes(2);
});

it('recovers Medusa 2.24.3 exec suffix flags only for this exact script and separator', async () => {
  const original = process.argv;
  const file = require.resolve('../purchase-limit-maintenance');
  try {
    const argv = [process.execPath, 'medusa', 'exec', file, '--', '--mode=audit', '--through=' + through.toISOString()];
    process.argv = argv;
    await maintenance({ container, args: [] });
    expect(scan).toHaveBeenCalledWith(expect.objectContaining(page), container);
    process.argv = argv.filter((arg) => arg !== '--');
    await expect(maintenance({ container, args: [] })).rejects.toThrow();
    process.argv = argv.map((arg) => (arg === file ? 'other-script.ts' : arg));
    await expect(maintenance({ container, args: [] })).rejects.toThrow();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(upsertHistoricalOrder).not.toHaveBeenCalled();
  } finally {
    process.argv = original;
  }
});
