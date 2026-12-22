import { resolve } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { assertAdditiveMigrations } from './migration-policy';
import { maybeReportMigrationSizes, sizeTargetsToReport } from './migration-size-diagnostic';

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
  expect(sizeTargetsToReport(true, liveCore, [migration])).toHaveLength(1);
  const { query, write } = capture([{ estimated_rows: '240', total_bytes: '8192', index_bytes: '2048' }]);

  await maybeReportMigrationSizes(true, liveCore, [migration], 1, query, write);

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

  await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

  expect(query).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it.each(['-1', '-2', 'NaN', '9007199254740992'])(
  'marks an unusable row estimate as unmeasured but keeps valid sizes: %s',
  async (estimate) => {
    const { query, write } = capture([{ estimated_rows: estimate, total_bytes: '8192', index_bytes: '2048' }]);

    await maybeReportMigrationSizes(true, liveCore, [migration], 2, query, write);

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

  await maybeReportMigrationSizes(true, liveCore, [migration], 1, query, write);

  expect(JSON.parse(write.mock.calls[0][0])).toEqual({ step: 'idx185-size', coreSlot: 1, available: 0 });
});

it('reports missing tables without reading rows', async () => {
  const { query, write } = capture([]);

  await maybeReportMigrationSizes(true, liveCore, [migration], 1, query, write);

  expect(JSON.parse(write.mock.calls[0][0])).toEqual({ step: 'idx185-size', coreSlot: 1, available: 0 });
});

it('does not reveal a driver error or change the exact sql-review policy', async () => {
  const query = jest.fn().mockRejectedValue(new Error('private connection details'));
  const write = jest.fn();

  await maybeReportMigrationSizes(true, liveCore, [migration], 1, query, write);

  expect(write).toHaveBeenCalledWith(JSON.stringify({ step: 'idx185-size', coreSlot: 1, available: 0 }));
  expect(write.mock.calls[0][0]).not.toContain('private connection details');
  expect(() => assertAdditiveMigrations([migration], liveCore)).not.toThrow();
  expect(() => assertAdditiveMigrations([migration], { ...liveCore, stage: 'demo' })).toThrow('maintenance review');
});

describe('idx188 sales_order_lines size', () => {
  const extraSend = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1796259923507,
  )!;

  it('reports only the exact pending idx188 in live services Core check-only', async () => {
    expect(extraSend.hash).toBe('486d5ccd646df2b60fec7d45b60aa2131c8c9b8bbd677130fc5130754300f9c7');
    const { query, write } = capture([{ estimated_rows: '1000', total_bytes: '65536', index_bytes: '16384' }]);

    await maybeReportMigrationSizes(true, liveCore, [extraSend], 2, query, write);

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('FROM pg_class');
    expect(query.mock.calls[0][0]).toContain("to_regclass('public.sales_order_lines')");
    expect(query.mock.calls[0][0]).not.toMatch(/count\(|FROM\s+(public\.)?sales_order_lines/i);
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(write.mock.calls[0][0])).toEqual({
      step: 'idx188-size',
      coreSlot: 2,
      available: 1,
      estimatedRows: 1000,
      totalBytes: 65536,
      indexBytes: 16384,
    });
  });

  it.each([
    [false, liveCore, [extraSend]],
    [true, { ...liveCore, stage: 'demo' }, [extraSend]],
    [true, { ...liveCore, deployment: 'lcnine-auth' }, [extraSend]],
    [true, { ...liveCore, service: 'analytics' }, [extraSend]],
    [true, liveCore, [{ ...extraSend, hash: 'changed' }]],
    [true, liveCore, [{ ...extraSend, folderMillis: extraSend.folderMillis + 1 }]],
    [true, liveCore, []],
  ] as const)('does not query or log outside the exact context', async (checkOnly, context, pending) => {
    const { query, write } = capture([]);

    await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

    expect(query).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each([[[]], [[{ estimated_rows: '10', total_bytes: '-1', index_bytes: '0' }]]])(
    'marks a missing table or invalid size as unavailable: %j',
    async (rows) => {
      const { query, write } = capture(rows);

      await maybeReportMigrationSizes(true, liveCore, [extraSend], 1, query, write);

      expect(JSON.parse(write.mock.calls[0][0])).toEqual({ step: 'idx188-size', coreSlot: 1, available: 0 });
    },
  );

  it('keeps an unusable row estimate null', async () => {
    const { query, write } = capture([{ estimated_rows: '-1', total_bytes: '8192', index_bytes: '0' }]);

    await maybeReportMigrationSizes(true, liveCore, [extraSend], 1, query, write);

    expect(JSON.parse(write.mock.calls[0][0])).toMatchObject({
      step: 'idx188-size',
      available: 1,
      estimatedRows: null,
    });
  });

  it('does not reveal a driver error', async () => {
    const query = jest.fn().mockRejectedValue(new Error('private connection details'));
    const write = jest.fn();

    await maybeReportMigrationSizes(true, liveCore, [extraSend], 1, query, write);

    expect(write).toHaveBeenCalledWith(JSON.stringify({ step: 'idx188-size', coreSlot: 1, available: 0 }));
    expect(write.mock.calls[0][0]).not.toContain('private connection details');
  });

  it('reports each pending reviewed table on its own line in journal order', async () => {
    const query = jest
      .fn()
      .mockResolvedValue({ rows: [{ estimated_rows: '1', total_bytes: '8192', index_bytes: '0' }] });
    const write = jest.fn();

    await maybeReportMigrationSizes(true, liveCore, [migration, extraSend], 1, query, write);

    expect(query.mock.calls.map(([sql]) => /to_regclass\('([^']+)'\)/.exec(sql)?.[1])).toEqual([
      'public.fulfillment_order_items',
      'public.sales_order_lines',
    ]);
    expect(write.mock.calls.map(([line]) => JSON.parse(line).step)).toEqual(['idx185-size', 'idx188-size']);
  });
});

describe('idx195 additive columns size', () => {
  const addonColumns = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1796872264682,
  )!;

  it('reports only two relation estimates for the exact pending live Core migration', async () => {
    expect(addonColumns.hash).toBe('84e3fc8bec006fae969e6761bfbf6f18970b92737f2c9ecd2246c291ab4cb578');
    const { query, write } = capture([{ estimated_rows: '1000', total_bytes: '65536', index_bytes: '16384' }]);

    await maybeReportMigrationSizes(true, liveCore, [addonColumns], 1, query, write);

    expect(query.mock.calls.map(([sql]) => /to_regclass\('([^']+)'\)/.exec(sql)?.[1])).toEqual([
      'public.product_master_versions',
      'public.sales_order_lines',
    ]);
    expect(write.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      {
        step: 'idx195-product-versions-size',
        coreSlot: 1,
        available: 1,
        estimatedRows: 1000,
        totalBytes: 65536,
        indexBytes: 16384,
      },
      {
        step: 'idx195-order-lines-size',
        coreSlot: 1,
        available: 1,
        estimatedRows: 1000,
        totalBytes: 65536,
        indexBytes: 16384,
      },
    ]);
  });

  it.each([
    [false, liveCore, [addonColumns]],
    [true, { ...liveCore, stage: 'demo' }, [addonColumns]],
    [true, { ...liveCore, service: 'analytics' }, [addonColumns]],
    [true, liveCore, [{ ...addonColumns, hash: 'changed' }]],
    [true, liveCore, []],
  ] as const)('does not query outside the reviewed context: %j', async (checkOnly, context, pending) => {
    const { query, write } = capture([]);

    await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

    expect(query).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('idx199 consignment handovers size', () => {
  const handoverColumns = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1797300546300,
  )!;

  it('reports only the handover table estimate for the exact pending live Core migration', async () => {
    expect(handoverColumns.hash).toBe('3ad7d50c805893e5dc54359371ebde9b84ca0708fefa8fae56f52b5c83a30af4');
    const { query, write } = capture([{ estimated_rows: '12', total_bytes: '16384', index_bytes: '8192' }]);

    await maybeReportMigrationSizes(true, liveCore, [handoverColumns], 1, query, write);

    expect(query.mock.calls.map(([sql]) => /to_regclass\('([^']+)'\)/.exec(sql)?.[1])).toEqual([
      'public.consignment_waybill_handovers',
    ]);
    expect(write.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      {
        step: 'idx199-consignment-handovers-size',
        coreSlot: 1,
        available: 1,
        estimatedRows: 12,
        totalBytes: 16384,
        indexBytes: 8192,
      },
    ]);
  });

  it.each([
    [false, liveCore, [handoverColumns]],
    [true, { ...liveCore, stage: 'demo' }, [handoverColumns]],
    [true, { ...liveCore, service: 'analytics' }, [handoverColumns]],
    [true, liveCore, [{ ...handoverColumns, hash: 'changed' }]],
    [true, liveCore, []],
  ] as const)('does not query outside the reviewed context: %j', async (checkOnly, context, pending) => {
    const { query, write } = capture([]);

    await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

    expect(query).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('idx200 sellmate waybills size', () => {
  const sharedTracking = readMigrationFiles({ migrationsFolder: resolve(__dirname, '../../apps/core/drizzle') }).find(
    (entry) => entry.folderMillis === 1797382793384,
  )!;

  it('reports only the sellmate waybill table estimate for the exact pending live Core migration', async () => {
    expect(sharedTracking.hash).toBe('30f7afe0f63ea7b3fa6f657d58231f30761db8739bcacf824488a9f38ab3983f');
    const { query, write } = capture([{ estimated_rows: '900', total_bytes: '163840', index_bytes: '81920' }]);

    await maybeReportMigrationSizes(true, liveCore, [sharedTracking], 1, query, write);

    expect(query.mock.calls.map(([sql]) => /to_regclass\('([^']+)'\)/.exec(sql)?.[1])).toEqual([
      'public.sellmate_waybills',
    ]);
    expect(write.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      {
        step: 'idx200-sellmate-waybills-size',
        coreSlot: 1,
        available: 1,
        estimatedRows: 900,
        totalBytes: 163840,
        indexBytes: 81920,
      },
    ]);
  });

  it.each([
    [false, liveCore, [sharedTracking]],
    [true, { ...liveCore, stage: 'demo' }, [sharedTracking]],
    [true, liveCore, [{ ...sharedTracking, hash: 'changed' }]],
  ] as const)('does not query outside the reviewed context: %j', async (checkOnly, context, pending) => {
    const { query, write } = capture([]);

    await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

    expect(query).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('idx205 stock events size', () => {
  const stockEventIndexes = readMigrationFiles({
    migrationsFolder: resolve(__dirname, '../../apps/core/drizzle'),
  }).find((entry) => entry.folderMillis === 1797820515837)!;

  it('reports only the stock event table estimate for the exact pending live Core migration', async () => {
    expect(stockEventIndexes.hash).toBe('b2be5523b14a72cd2eec164201c01ba50a828775c316ed78d14071de9469cbaf');
    const { query, write } = capture([{ estimated_rows: '1200', total_bytes: '327680', index_bytes: '163840' }]);

    await maybeReportMigrationSizes(true, liveCore, [stockEventIndexes], 1, query, write);

    expect(query.mock.calls.map(([sql]) => /to_regclass\('([^']+)'\)/.exec(sql)?.[1])).toEqual(['public.stock_events']);
    expect(write.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      {
        step: 'idx205-stock-events-size',
        coreSlot: 1,
        available: 1,
        estimatedRows: 1200,
        totalBytes: 327680,
        indexBytes: 163840,
      },
    ]);
  });

  it.each([
    [false, liveCore, [stockEventIndexes]],
    [true, { ...liveCore, stage: 'demo' }, [stockEventIndexes]],
    [true, liveCore, [{ ...stockEventIndexes, hash: 'changed' }]],
  ] as const)('does not query outside the reviewed context: %j', async (checkOnly, context, pending) => {
    const { query, write } = capture([]);

    await maybeReportMigrationSizes(checkOnly, context, [...pending], 1, query, write);

    expect(query).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
