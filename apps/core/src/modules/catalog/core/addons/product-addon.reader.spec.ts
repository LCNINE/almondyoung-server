import { ProductAddonReader } from './product-addon.reader';

function selectChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit']) chain[m] = jest.fn(() => chain);
  chain.then = (resolve: (v: unknown[]) => unknown) => resolve(result);

  return chain;
}

function setup(rows: unknown[], optionRows: unknown[], sellable: { variantId: string; sellableQuantity: number }[]) {
  const results = [[{ masterId: 'm1', addons: [{ masterId: 'm2', variantId: 'v1', label: null, sortOrder: 0 }] }], rows, optionRows];
  const tx = { select: jest.fn(() => selectChain(results.shift() ?? [])) };
  const dbService = { run: jest.fn((fn: (t: unknown) => unknown, t?: unknown) => fn(t ?? tx)) };
  const sellableService = { getByVariantIds: jest.fn().mockResolvedValue(sellable) };
  const reader = new ProductAddonReader(dbService as never, sellableService as never);

  return { reader };
}

const baseRow = { masterId: 'm2', versionId: 'ver2', variantId: 'v1', productName: '리본', price: 500 };

describe('ProductAddonReader.viewsForVersion', () => {
  it('uses option labels when the variant has no name', async () => {
    const { reader } = setup(
      [{ ...baseRow, variantName: null }],
      [
        { variantId: 'v1', displayName: '빨강' },
        { variantId: 'v1', displayName: 'L' },
      ],
      [{ variantId: 'v1', sellableQuantity: 5 }],
    );

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.optionText).toBe('빨강 / L');
  });

  it('keeps the variant name when present', async () => {
    const { reader } = setup([{ ...baseRow, variantName: ' 금색 ' }], [], [{ variantId: 'v1', sellableQuantity: 5 }]);

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.optionText).toBe('금색');
    expect(view.sellableQuantity).toBe(5);
  });

  it('maps the unbounded sentinel to null', async () => {
    const { reader } = setup([{ ...baseRow, variantName: '금색' }], [], [{ variantId: 'v1', sellableQuantity: 99_999_999 }]);

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.sellableQuantity).toBeNull();
  });
});
