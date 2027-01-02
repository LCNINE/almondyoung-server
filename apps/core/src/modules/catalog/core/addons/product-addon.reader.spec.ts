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

describe('ProductAddonReader display fields', () => {
  it('carries the primary image file id and the addon-only flag', async () => {
    const { reader } = setup(
      [{ ...baseRow, variantName: '금색', thumbnail: 'file-1', isAddonOnly: true }],
      [],
      [{ variantId: 'v1', sellableQuantity: 5 }],
    );

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.thumbnail).toBe('file-1');
    expect(view.isAddonOnly).toBe(true);
  });

  it('falls back to null thumbnail and not addon-only when the active row is missing', async () => {
    const { reader } = setup([], [], []);

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.thumbnail).toBeNull();
    expect(view.isAddonOnly).toBe(false);
  });

  it('keeps thumbnail null when the product has no primary image', async () => {
    const { reader } = setup(
      [{ ...baseRow, variantName: '금색', thumbnail: null, isAddonOnly: false }],
      [],
      [{ variantId: 'v1', sellableQuantity: 5 }],
    );

    const [view] = await reader.viewsForVersion('m1', 'ver1');

    expect(view.thumbnail).toBeNull();
    expect(view.isAddonOnly).toBe(false);
  });
});

describe('ProductAddonReader option label scoping', () => {
  it('correlates option display rows through the variant own master and version', async () => {
    const addons = [
      { masterId: 'm2', variantId: 'v1', label: null, sortOrder: 0 },
      { masterId: 'm3', variantId: 'v2', label: null, sortOrder: 1 },
    ];
    const joins: unknown[] = [];
    const rows = [
      { masterId: 'm2', versionId: 'ver2', variantId: 'v1', productName: 'A', variantName: null, price: 1 },
      { masterId: 'm3', versionId: 'ver3', variantId: 'v2', productName: 'B', variantName: null, price: 2 },
    ];
    const results = [[{ masterId: 'm1', addons }], rows, [
      { variantId: 'v1', displayName: '빨강' },
      { variantId: 'v2', displayName: '파랑' },
    ]];
    const tx = {
      select: jest.fn(() => {
        const chain = selectChain(results.shift() ?? []);
        (chain.innerJoin as jest.Mock).mockImplementation((...args: unknown[]) => {
          joins.push(args);

          return chain;
        });

        return chain;
      }),
    };
    const dbService = { run: jest.fn((fn: (t: unknown) => unknown, t?: unknown) => fn(t ?? tx)) };
    const reader = new ProductAddonReader(dbService as never, { getByVariantIds: jest.fn().mockResolvedValue([]) } as never);

    const views = await reader.viewsForVersion('m1', 'ver1');

    expect(views.map((v) => v.optionText)).toEqual(['빨강', '파랑']);
    expect(joins.length).toBeGreaterThanOrEqual(6);
  });
});
