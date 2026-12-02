import { resolve } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { assertAdditiveMigrations } from './migration-policy';
import { maybeReportStockHoldSize, shouldReportStockHoldSize } from './migration-size-diagnostic';

const liveCore = { stage: 'live', deployment: 'lcnine-services', service: 'core' };
const migration = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
  (entry) => entry.folderMillis === 1796179621441,
)!;

function capture(rows: Record<string, unknown>[]) {
  const query = jest.fn().mockResolvedValue({ rows });
  const write = jest.fn();
  return { query, write };
}

it('reports only the exact pending idx185 in live services Core check-only', async () => {
  expect(shouldReportStockHoldSize(true, liveCore, [migration])).toBe(true);
  const { query, write } = capture([{ estimated_rows: '240', total_bytes: '8192', index_bytes: '2048' }]);

  await maybeReportStockHoldSize(true, liveCore, [migration], 1, query, write);

  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain('FROM pg_class');
  expect(query.mock.calls[0][0]).toContain("to_regclass('public.fulfillment_order_items')");
  expect(JSON.parse(write.mock.calls[0][0])).toEqual({
    step: 'idx185-size',
    coreSlot: 1,
    available: 1,
    estimatedRows: 240,
    totalBytes: 8192,
    indexBytes: 2048,
  });
});

it.each([
  [false, liveCore, [migration]],
  [true, { ...liveCore, stage: 'demo' }, [migration]],
  [true, { ...liveCore, deployment: 'lcnine-auth' }, [migration]],
  [true, { ...liveCore, service: 'analytics' }, [migration]],
  [true, liveCore, [{ ...migration, hash: 'changed' }]],
  [true, liveCore, [{ ...migration, folderMillis: migration.folderMillis + 1 }]],
  [true, liveCore, []],
] as const)('does not query or log outside the exact context', async (checkOnly, context, pending) => {
  const { query, write } = capture([]);

  await maybeReportStockHoldSize(checkOnly, context, [...pending], 1, query, write);

  expect(query).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it.each(['-1', '-2', 'NaN', '9007199254740992'])(
  'marks an unusable row estimate as unmeasured but keeps valid sizes: %s',
  async (estimate) => {
    const { query, write } = capture([{ estimated_rows: estimate, total_bytes: '8192', index_bytes: '2048' }]);

    await maybeReportStockHoldSize(true, liveCore, [migration], 2, query, write);

    expect(JSON.parse(write.mock.calls[0][0])).toEqual({
      step: 'idx185-size',
      coreSlot: 2,
      available: 1,
      estimatedRows: null,
      totalBytes: 8192,
      indexBytes: 2048,
    });
  },
);

it.each([
  { total_bytes: '-1', index_bytes: '2048' },
  { total_bytes: 'NaN', index_bytes: '2048' },
  { total_bytes: '9007199254740992', index_bytes: '2048' },
  { total_bytes: '8192', index_bytes: '-1' },
])('does not claim a size when a byte count is invalid: %j', async (sizes) => {
  const { query, write } = capture([{ estimated_rows: '240', ...sizes }]);

  await maybeReportStockHoldSize(true, liveCore, [migration], 1, query, write);

  expect(JSON.parse(write.mock.calls[0][0])).toEqual({ step: 'idx185-size', coreSlot: 1, available: 0 });
});

it('reports missing tables without reading rows', async () => {
  const { query, write } = capture([]);

  await maybeReportStockHoldSize(true, liveCore, [migration], 1, query, write);

  expect(JSON.parse(write.mock.calls[0][0])).toEqual({ step: 'idx185-size', coreSlot: 1, available: 0 });
});

it('does not reveal a driver error or change the exact sql-review policy', async () => {
  const query = jest.fn().mockRejectedValue(new Error('private connection details'));
  const write = jest.fn();

  await maybeReportStockHoldSize(true, liveCore, [migration], 1, query, write);

  expect(write).toHaveBeenCalledWith(JSON.stringify({ step: 'idx185-size', coreSlot: 1, available: 0 }));
  expect(write.mock.calls[0][0]).not.toContain('private connection details');
  expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  expect(() => assertAdditiveMigrations([migration], { ...liveCore, stage: 'demo' })).toThrow('maintenance review');
});
