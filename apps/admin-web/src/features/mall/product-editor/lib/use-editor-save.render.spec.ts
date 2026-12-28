/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { products } from '@/lib/api/domains';
import type { MasterVersionDetailDto } from '@/lib/services/products/products-detail.types';
import type { MasterVersionDto } from '@/lib/types/dto/products';
import { toProductOptionsFormValues } from '../../products-detail/components/options/product-options-model';
import type { EditorForm, LoadedEditor } from './save-plan';
import { BLOCK_REASONS, type ViewOnly } from './editor-saver';
import { WriteBlocked, waitForWrites } from './open-writes';
import { useEditorSave } from './use-editor-save';

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

let mockDenied: string[] = [];
let mockStatus = 'ready';
let mockViewOnly: ViewOnly | null = null;
const mockUpdateVersion = jest.fn();
const mockUpdateVariants = jest.fn();
const mockReplaceRules = jest.fn();
const mockSaveMatchings = jest.fn();
const mockCreateDraft = jest.fn();
const mockTakeOver = jest.fn();
const mockCreateSku = jest.fn();
const onDraft = jest.fn();
const mockReadMatchings = jest.fn();
const reportNewSkus = jest.fn();
let mockOnSearch: () => Promise<void> = async () => undefined;

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: {
    searchAdvanced: async ({ q }: { q: string }) => {
      await mockOnSearch();

      return { items: [], total: 0, q };
    },
  },
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: { getById: jest.fn(), listByMaster: jest.fn() },
    pricing: { versions: { getRules: jest.fn() } },
  },
}));

jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: {
    getVariantMatchingBatch: (dto: unknown) => mockReadMatchings(dto),
  },
}));

jest.mock('@/hooks/use-permission', () => ({
  useCanRun: (...actions: { permission: readonly string[] }[]) => ({
    status: mockStatus,
    allowed: !actions.some((action) =>
      action.permission.some((key) => mockDenied.includes(key))
    ),
  }),
}));

jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'me' } }),
}));

jest.mock('@/lib/services/inventory/mutations', () => ({
  useCreateSku: () => ({ mutateAsync: mockCreateSku }),
}));

jest.mock('@/lib/services/products/mutations', () => ({
  useCreateMasterDraftVersion: () => ({ mutateAsync: mockCreateDraft }),
  useDeleteDraftProductVersion: () => ({ mutateAsync: jest.fn() }),
  useTakeOverDraftVersion: () => ({ mutateAsync: mockTakeOver }),
  useUpdateMasterVersion: Object.assign(
    () => ({ mutateAsync: mockUpdateVersion }),
    { permission: ['catalog.product.write'] }
  ),
  useBulkUpdateDraftVariants: Object.assign(
    () => ({ mutateAsync: mockUpdateVariants }),
    { permission: ['catalog.product.write'] }
  ),
  useReplaceVersionPricingRules: Object.assign(
    () => ({ mutateAsync: mockReplaceRules }),
    { permission: ['catalog.price.write'] }
  ),
}));

jest.mock('@/lib/services/matching/mutations', () => ({
  useUpdateVariantStockPolicy: () => ({ mutateAsync: jest.fn() }),
  useBulkUpsertVariantMatching: Object.assign(
    () => ({ mutateAsync: mockSaveMatchings }),
    { permission: ['order.matching.write'] }
  ),
}));

const EMPTY_VERSION: MasterVersionDetailDto = {
  id: 'ver-1',
  masterId: 'm-1',
  version: 1,
  status: 'draft',
  name: '젤',
  description: null,
  descriptionHtml: null,
  brand: null,
  seoTitle: null,
  seoDescription: null,
  seoKeywords: null,
  isWholesaleOnly: null,
  isMembershipOnly: null,
  parentVersionId: null,
  draftOwnerId: 'me',
  createdAt: '',
  updatedAt: '',
  categories: [],
  images: [],
  optionGroups: [],
  variants: [
    {
      id: 'var-1',
      variantName: null,
      imageId: null,
      displayOrder: null,
      status: 'active',
      isDefault: true,
      createdAt: '',
      updatedAt: '',
      optionValues: [],
    },
  ],
};

const VERSION = EMPTY_VERSION;

function toOptions(
  values: string[]
): Partial<Pick<MasterVersionDetailDto, 'optionGroups' | 'variants'>> {
  const [variant] = EMPTY_VERSION.variants;

  if (values.length === 0) {
    return {};
  }

  return {
    optionGroups: [
      {
        id: 'g',
        displayName: '색상',
        sortOrder: 1,
        values: values.map((id, index) => ({
          id,
          optionGroupId: 'g',
          displayName: id,
          sortOrder: index + 1,
        })),
      },
    ],
    variants: values.map((id, index) => ({
      ...variant,
      id: `var-${index + 1}`,
      optionValues: [{ id, optionGroupId: 'g' }],
    })),
  };
}

function setup(
  loadedMatchings: LoadedEditor['matchings'] = null,
  isLive = false,
  options: string[] = [],
  draftOwnerId: string | null = 'me',
  wrapper?: typeof StrictMode
) {
  const VERSION = { ...EMPTY_VERSION, draftOwnerId, ...toOptions(options) };
  const loaded = {
    version: isLive ? { ...VERSION, status: 'active' as const } : VERSION,
    rules: { basePriceRules: [], membershipPriceRules: [] },
    matchings: loadedMatchings,
  };

  const ref: { current: EditorForm } = {
    current: {
      basics: { name: '젤' },
      groups: toProductOptionsFormValues(VERSION).groups,
      rows: [
        ...VERSION.variants.map(({ id }, index) => ({
          key: options.length > 0 ? `existing-${options[index]}` : 'single',
          variantId: id,
          label: '',
          price: null,
          membershipPrice: null,
          sku: null,
          bundle: null,
          quantityPerSale: 1,
          saleMode: 'backorder' as const,
          date: null,
          discontinuing: false,
          policy: loadedMatchings?.find((item) => item.variantId === id)
            ?.stockPolicy,
          active: true,
        })),
      ],
    },
  };
  const { result, rerender, unmount } = renderHook(
    () =>
      useEditorSave({
        masterId: 'm-1',
        versionId: 'ver-1',
        loaded: isLive ? { ...loaded, live: loaded } : loaded,
        onDraft,
        viewOnly: mockViewOnly,
        getForm: () => ref.current,
        markGone: () => () => undefined,
        reportNewSkus,
        updateForm: (update) => {
          ref.current = update(ref.current);
        },
      }),
    { wrapper }
  );

  return { ref, result, rerender, unmount };
}

beforeEach(() => {
  mockDenied = [];
  mockStatus = 'ready';
  mockViewOnly = null;
  mockOnSearch = async () => undefined;
  jest.clearAllMocks();
  mockUpdateVersion.mockResolvedValue(VERSION);
  mockReplaceRules.mockResolvedValue({
    basePriceRules: [],
    membershipPriceRules: [],
  });
});

function editPrice(ref: { current: EditorForm }) {
  ref.current = {
    ...ref.current,
    rows: ref.current.rows.map((row) => ({ ...row, price: 1000 })),
  };
}

it('바뀐 가격을 이 버전에 저장하고 상태를 알려 준다', async () => {
  const { ref, result } = setup();
  expect(result.current.state).toBe('idle');
  editPrice(ref);

  act(() => result.current.schedule());
  expect(result.current.state).toBe('saving');

  await act(() => result.current.flush());
  expect(result.current.state).toBe('saved');
  expect(mockReplaceRules).toHaveBeenCalledTimes(1);
  expect(mockReplaceRules).toHaveBeenCalledWith(
    expect.objectContaining({ masterId: 'm-1', versionId: 'ver-1' })
  );
  expect(mockUpdateVersion).not.toHaveBeenCalled();
});

it('작성자가 없는 드래프트는 처음 고칠 때 내 것이 되고, 그 작성자를 알려 준다', async () => {
  mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
  jest.mocked(products.versions.getById).mockResolvedValue(VERSION);
  jest
    .mocked(products.pricing.versions.getRules)
    .mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });
  const { ref, result } = setup(null, false, [], null);
  expect(result.current.getOwnerId()).toBeNull();
  editPrice(ref);
  act(() => result.current.schedule());

  await act(() => result.current.flush());

  expect(mockTakeOver.mock.calls).toEqual([
    [{ masterId: 'm-1', versionId: 'ver-1', expectedOwnerId: null }],
  ]);
  expect(result.current.getOwnerId()).toBe('me');
  expect(mockReplaceRules).toHaveBeenCalledTimes(1);
});

it('추가 상품이나 수량 할인이 다른 직원 것이라 거절됐다고 알리면 저장을 멈추고 그 뒤로 보내지 않는다', async () => {
  const { ref, result } = setup();
  const taken = Object.assign(new Error('forbidden'), {
    response: { status: 403, data: { code: 'DRAFT_OWNED_BY_OTHER' } },
  });

  act(() => result.current.reportRefusal(new Error('timeout')));
  expect(result.current.getBlock()).toBeNull();

  act(() => result.current.reportRefusal(taken));
  await act(() => result.current.flush().catch(() => undefined));

  expect(result.current.getBlock()).toBe('takenOver');
  expect(result.current.state).toBe('error');

  editPrice(ref);
  act(() => result.current.schedule());
  await act(() => result.current.flush().catch(() => undefined));

  expect(mockReplaceRules).not.toHaveBeenCalled();
});

it.each(['takenOver', 'otherTab'] as const)(
  '멈춘 뒤에는(%s) 밀린 저장이 없어도 따로 저장하는 칸과 사진, 새 재고, 게시가 모두 멈춘다',
  async (reason) => {
    const { result, rerender } = setup();
    await act(() => result.current.prepare());

    if (reason === 'takenOver') {
      const error = Object.assign(new Error('forbidden'), {
        response: { status: 403, data: { code: 'DRAFT_OWNED_BY_OTHER' } },
      });
      act(() => result.current.reportRefusal(error));
      await act(() => result.current.flush().catch(() => undefined));
    } else {
      mockViewOnly = 'otherTab';
      rerender();
    }

    const text = BLOCK_REASONS[reason];
    await expect(result.current.prepare()).rejects.toThrow(text);
    await expect(result.current.flush()).rejects.toThrow();
    expect(
      await act(() =>
        result.current.createSkus([{ rowKey: 'single', sku: { name: '젤' } }])
      )
    ).toEqual({ status: 'refused', reason: text });
    expect(mockSaveMatchings).not.toHaveBeenCalled();
  }
);

const UNLINKED: LoadedEditor['matchings'] = [
  {
    variantId: 'var-1',
    exists: true,
    projection: null,
    matching: null,
    stockPolicy: { preStockSellable: false, alwaysSellableZeroStock: true },
  },
];

function hold() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { held, release: () => release() };
}

describe('쓸 수 있는지는 요청마다 보내기 바로 전에 다시 본다', () => {
  const takenOver = Object.assign(new Error('forbidden'), {
    response: { status: 403, data: { code: 'DRAFT_OWNED_BY_OTHER' } },
  });

  it('앞 요청을 기다리는 동안 멈추면 같은 저장의 남은 요청은 보내지 않는다', async () => {
    const { ref, result, rerender } = setup();
    const { held, release } = hold();
    editPrice(ref);
    ref.current = { ...ref.current, basics: { name: '새 이름' } };
    mockUpdateVersion.mockImplementation(() =>
      held.then(() => ({ ...VERSION, name: '새 이름' }))
    );
    act(() => result.current.schedule());
    const saving = result.current.flush().catch(() => undefined);
    await waitFor(() => expect(mockUpdateVersion).toHaveBeenCalledTimes(1));

    mockViewOnly = 'otherTab';
    rerender();
    await act(async () => {
      release();
      await saving;
    });

    expect(mockUpdateVersion).toHaveBeenCalledTimes(1);
    expect(mockReplaceRules).not.toHaveBeenCalled();
  });

  it('이름이 같은 재고를 찾는 동안 멈추면 만들지 않고, 만들었을지 모른다고도 하지 않는다', async () => {
    const { result, rerender } = setup(UNLINKED);
    const { held, release } = hold();
    const search = jest.fn(() => held);
    mockOnSearch = search;
    const creating = result.current.createSkus([
      { rowKey: 'single', sku: { name: '젤' } },
    ]);
    await waitFor(() => expect(search).toHaveBeenCalled());

    mockViewOnly = 'otherTab';
    rerender();
    await act(async () => {
      release();
      expect(await creating).toEqual({
        status: 'refused',
        reason: BLOCK_REASONS.otherTab,
      });
    });

    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(result.current.getUnknownRows().size).toBe(0);
  });

  it('드래프트를 만든 뒤에 멈춘 준비는 실패한다', async () => {
    mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
    jest.mocked(products.versions.getById).mockResolvedValue(VERSION);
    jest
      .mocked(products.pricing.versions.getRules)
      .mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });
    mockReplaceRules.mockRejectedValue(takenOver);
    const { ref, result } = setup(null, false, [], null);
    editPrice(ref);

    await act(() =>
      expect(result.current.prepare()).rejects.toThrow(BLOCK_REASONS.takenOver)
    );
    expect(result.current.isReady()).toBe(true);
  });
});

it('가격 권한이 없으면 가격을 보내지 않고, 저장했다고 하지 않는다', async () => {
  mockDenied = ['catalog.price.write'];
  const { ref, result } = setup();
  editPrice(ref);
  act(() => result.current.schedule());

  await act(async () => {
    await expect(result.current.flush()).rejects.toThrow();
  });

  expect(mockReplaceRules).not.toHaveBeenCalled();
  expect(result.current.state).toBe('idle');
  expect(result.current.getHeld()).toEqual(['denied']);
});

it('권한이 돌아오면 남겨 둔 가격을 저절로 보내고, 보내기 전에는 저장했다고 하지 않는다', async () => {
  jest.useFakeTimers();
  mockDenied = ['catalog.price.write'];
  const { ref, result, rerender } = setup();
  editPrice(ref);
  act(() => result.current.schedule());
  await act(() => jest.advanceTimersByTimeAsync(800));
  expect(result.current.state).toBe('idle');

  mockDenied = [];
  rerender();
  expect(result.current.state).not.toBe('saved');
  expect(result.current.getHeld()).toEqual(['denied']);
  await act(() => jest.advanceTimersByTimeAsync(800));
  jest.useRealTimers();

  expect(mockReplaceRules).toHaveBeenCalledTimes(1);
  expect(result.current.state).toBe('saved');
  expect(result.current.getHeld()).toEqual([]);
});

it('비운 상품명이 남아 있으면 저장했다고 하지 않고 flush 를 거절한다', async () => {
  const { ref, result } = setup();
  ref.current = { ...ref.current, basics: { name: '' } };
  act(() => result.current.schedule());

  await act(async () => {
    await expect(result.current.flush()).rejects.toThrow();
  });

  expect(mockUpdateVersion).not.toHaveBeenCalled();
  expect(result.current.state).toBe('idle');
  expect(result.current.getHeld()).toEqual(['name']);
});

it.each(['loading', 'error'])(
  '권한이 %s 면 보내지 않고, 확인되면 저절로 저장한다',
  async (status) => {
    jest.useFakeTimers();
    mockStatus = status;
    const { ref, result, rerender } = setup();
    editPrice(ref);
    act(() => result.current.schedule());
    await act(() => jest.advanceTimersByTimeAsync(800));

    expect(mockReplaceRules).not.toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
    expect(result.current.getHeld()).toEqual(['permission']);

    mockStatus = 'ready';
    rerender();
    await act(() => jest.advanceTimersByTimeAsync(800));

    expect(mockReplaceRules).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('saved');
    jest.useRealTimers();
  }
);

it('응답이 끊긴 이름을 권한을 모르는 동안 되돌려도 저장했다고 하지 않는다', async () => {
  jest.useFakeTimers();
  const { ref, result, rerender } = setup();
  const before = ref.current;
  mockUpdateVersion.mockRejectedValueOnce(new Error('timeout'));
  ref.current = { ...before, basics: { name: '새 이름' } };
  act(() => result.current.schedule());
  await act(() => jest.advanceTimersByTimeAsync(800));
  expect(result.current.state).toBe('error');

  mockStatus = 'loading';
  rerender();
  ref.current = before;
  act(() => result.current.schedule());
  await act(() => jest.advanceTimersByTimeAsync(800));

  expect(result.current.state).toBe('idle');
  await expect(result.current.flush()).rejects.toThrow();
  jest.useRealTimers();
});

describe('판매 중 상품', () => {
  beforeEach(() => {
    jest
      .mocked(products.versions.getById)
      .mockImplementation(async (_masterId, id) => ({
        ...VERSION,
        id,
        status: id === 'ver-1' ? 'active' : 'draft',
      }));
    jest
      .mocked(products.pricing.versions.getRules)
      .mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });
  });

  it('처음 고치면 드래프트를 만들고 그 뒤로는 거기에 저장한다', async () => {
    mockCreateDraft.mockResolvedValue({ id: 'ver-2' });
    const { ref, result } = setup(null, true);
    editPrice(ref);

    act(() => result.current.schedule());
    await act(() => result.current.flush());

    expect(mockCreateDraft.mock.calls).toEqual([
      [
        {
          masterId: 'm-1',
          dto: { parentVersionId: 'ver-1', copyMappings: true },
        },
      ],
    ]);
    expect(onDraft).toHaveBeenCalledWith('ver-2');
    expect(result.current.getOwnerId()).toBe('me');
    expect(products.versions.getById).toHaveBeenCalledWith('m-1', 'ver-2');
    expect(mockReplaceRules).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: 'ver-2' })
    );
  });

  it('만들었다는 응답만 끊겼으면 다시 시도할 때 만들어진 드래프트를 쓴다', async () => {
    const created: MasterVersionDto = {
      id: 'ver-2',
      masterId: 'm-1',
      version: 2,
      status: 'draft',
      name: '젤',
      parentVersionId: 'ver-1',
      draftOwnerId: 'me',
      children: [],
      createdAt: '',
      updatedAt: '',
    };
    mockCreateDraft.mockRejectedValueOnce(new Error('timeout'));
    jest.mocked(products.versions.listByMaster).mockResolvedValue([created]);
    const { ref, result } = setup(null, true);
    editPrice(ref);
    act(() => result.current.schedule());
    await act(async () => {
      await expect(result.current.flush()).rejects.toThrow('timeout');
    });

    await act(() => result.current.retry());

    expect(mockCreateDraft).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledWith('ver-2');
    expect(mockReplaceRules).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: 'ver-2' })
    );
  });

  it('드래프트가 필요한 일은 고친 것이 없어도 드래프트를 만든다', async () => {
    mockCreateDraft.mockResolvedValue({ id: 'ver-2' });
    const { result } = setup(null, true);

    await act(() => result.current.prepare());

    expect(mockCreateDraft).toHaveBeenCalledTimes(1);
  });
});

describe('새 재고', () => {
  const request = [
    { rowKey: 'single', sku: { name: '젤', stockType: 'infinite' as const } },
  ];

  const POLICY = { preStockSellable: false, alwaysSellableZeroStock: true };

  function matching(skuId: string | null) {
    return {
      variantId: 'var-1',
      masterId: 'm-1',
      exists: true,
      projection: null,
      matching: skuId
        ? {
            id: 'match-1',
            variantId: 'var-1',
            isGift: false,
            createdAt: '',
            updatedAt: '',
            stockPolicy: POLICY,
            status: 'matched' as const,
            strategy: 'variant' as const,
            links: [{ skuId, skuName: '젤', quantity: 1 }],
          }
        : null,
      stockPolicy: POLICY,
    };
  }

  it('저장하지 못한 내용이 있으면 만들지 않고 이유를 준다', async () => {
    const { ref, result } = setup([matching(null)]);
    ref.current = { ...ref.current, basics: { name: '' } };

    await act(async () => {
      expect(await result.current.createSkus(request)).toEqual({
        status: 'notSaved',
        held: 'name',
      });
    });
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(reportNewSkus.mock.calls).toEqual([['saving'], ['settled']]);
  });

  it('작성자가 없는 드래프트면 내 것으로 만들어 견준 뒤에 만들고, 견주지 못하면 만들지 않는다', async () => {
    mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
    jest
      .mocked(products.pricing.versions.getRules)
      .mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });
    mockReadMatchings.mockResolvedValue({ data: [matching(null)] });
    jest
      .mocked(products.versions.getById)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(VERSION);
    mockSaveMatchings.mockImplementation(async (dto: Sent) => answer(dto));
    const { result } = setup([matching(null)], false, [], null);

    await act(async () => {
      expect(await result.current.createSkus(request)).toEqual({
        status: 'notSaved',
        held: null,
      });
    });
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(reportNewSkus).toHaveBeenLastCalledWith('settled');

    await act(async () => {
      expect(await result.current.createSkus(request)).toEqual({
        status: 'created',
        count: 1,
      });
    });
    expect(mockTakeOver).toHaveBeenCalledTimes(1);
  });

  type Sent = {
    items: unknown[];
    newStocks?: { variantId: string; newSku: { id: string; name: string } }[];
  };

  function answer({ items, newStocks }: Sent) {
    if (!newStocks) {
      return { data: items.map(() => matching('made')) };
    }

    return {
      data: [],
      createdStocks: newStocks.map(({ variantId, newSku }) => ({
        variantId,
        skuId: newSku.id,
        skuName: newSku.name,
        skuCode: 'P1',
      })),
    };
  }

  it('만드는 동안 판매 시작이 기다리고, 만든 재고의 연결까지 저장한 뒤 끝난다', async () => {
    const { ref, result } = setup([matching(null)]);
    let finish: () => void = () => undefined;
    mockSaveMatchings.mockImplementationOnce(
      (dto: Sent) =>
        new Promise((resolve) => {
          finish = () => resolve(answer(dto));
        })
    );
    mockSaveMatchings.mockImplementationOnce(async () => ({
      data: [matching(ref.current.rows[0].sku?.id ?? null)],
    }));
    const seen: unknown[] = [];

    await act(async () => {
      const job = result.current.createSkus(request);
      await Promise.resolve();
      const flushed = result.current
        .flush()
        .then(() => seen.push(reportNewSkus.mock.lastCall?.[0]));
      await Promise.resolve();
      await waitFor(() => expect(mockSaveMatchings).toHaveBeenCalled());
      expect(seen).toEqual([]);
      finish();
      await job;
      await flushed;
    });

    expect(seen).toEqual(['settled']);
    expect(mockSaveMatchings.mock.calls[1][0].items).toEqual([
      expect.objectContaining({
        links: [{ skuId: ref.current.rows[0].sku?.id, quantity: 1 }],
        expectedLinks: [],
      }),
    ]);
    expect(result.current.state).toBe('saved');
  });

  it('결과를 모르는 재고는 다른 저장이 막혀 있어도 다시 확인이 같은 요청을 보내 풀린다', async () => {
    const { ref, result } = setup([matching(null)]);
    mockSaveMatchings.mockRejectedValueOnce(new Error('timeout'));

    await act(async () => {
      expect(await result.current.createSkus(request)).toEqual({
        status: 'unknown',
      });
    });
    expect(reportNewSkus).toHaveBeenLastCalledWith('failed');
    expect([...result.current.getUnknownRows()]).toEqual(['single']);

    mockReplaceRules.mockRejectedValue(new Error('offline'));
    editPrice(ref);
    act(() => result.current.schedule());
    await act(() => result.current.flush().catch(() => undefined));
    expect(result.current.state).toBe('error');
    expect(mockSaveMatchings).toHaveBeenCalledTimes(1);

    mockSaveMatchings.mockImplementation(async (dto: Sent) => answer(dto));
    await act(async () => {
      expect(await result.current.recheckSkus()).toEqual({
        status: 'created',
        count: 1,
      });
    });

    expect(mockSaveMatchings.mock.calls[1]).toEqual(
      mockSaveMatchings.mock.calls[0]
    );
    expect(reportNewSkus).toHaveBeenLastCalledWith('settled');
    expect(ref.current.rows[0].sku?.name).toBe('젤');
  });

  it('모르는 동안 만들기를 다시 부르면 새로 만들지 않고 같은 요청을 확인한다', async () => {
    const { result } = setup([matching(null)]);
    mockSaveMatchings.mockRejectedValueOnce(new Error('timeout'));
    await act(() => result.current.createSkus(request));
    mockSaveMatchings.mockImplementation(async (dto: Sent) => answer(dto));

    await act(async () => {
      expect(await result.current.createSkus(request)).toEqual({
        status: 'created',
        count: 1,
      });
    });

    expect(mockSaveMatchings.mock.calls[1]).toEqual(
      mockSaveMatchings.mock.calls[0]
    );
  });
});

describe('저장하는 동안 고른 값', () => {
  const POLICY = { preStockSellable: true, alwaysSellableZeroStock: false };

  function matching(variantId: string, skuId: string | null) {
    return {
      variantId,
      exists: true,
      projection: null,
      stockPolicy: POLICY,
      matching: skuId
        ? {
            variantId,
            isGift: false,
            createdAt: '',
            updatedAt: '',
            stockPolicy: POLICY,
            status: 'matched' as const,
            links: [{ skuId, skuName: skuId, quantity: 1 }],
          }
        : null,
    };
  }

  it('다른 옵션의 가격 요청이 느린 동안 지금 값을 고르면, 버린 내 연결은 다시 보내지 않는다', async () => {
    const { ref, result } = setup(
      [matching('var-1', null), matching('var-2', null)],
      false,
      ['a', 'b']
    );
    const editRow = (index: number, change: object) => {
      ref.current = {
        ...ref.current,
        rows: ref.current.rows.map((row, at) =>
          at === index ? { ...row, ...change } : row
        ),
      };
    };
    mockReadMatchings.mockResolvedValue({
      data: [matching('var-1', 'theirs')],
    });
    mockSaveMatchings.mockRejectedValueOnce(
      Object.assign(new Error('conflict'), {
        statusCode: 409,
        response: {
          code: 'VARIANT_LINKS_CHANGED',
          message: 'conflict',
          errors: [
            { variantId: 'var-1', links: [{ skuId: 'theirs', quantity: 1 }] },
          ],
        },
      })
    );
    editRow(0, { sku: { id: 'mine', name: 'mine' } });
    act(() => result.current.schedule());
    await act(() => result.current.flush().catch(() => undefined));
    expect(result.current.getHeld()).toEqual(['links']);
    mockSaveMatchings.mockClear();
    mockSaveMatchings.mockResolvedValue({ data: [matching('var-1', 'mine')] });

    let finish: () => void = () => undefined;
    mockReplaceRules.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ basePriceRules: [], membershipPriceRules: [] });
        })
    );
    editRow(1, { price: 1000 });
    act(() => result.current.schedule());

    await act(async () => {
      const saved = result.current.flush().catch(() => undefined);
      await waitFor(() => expect(mockReplaceRules).toHaveBeenCalled());
      const chosen = result.current.chooseLinks('var-1', 'current');
      finish();
      await chosen;
      await saved;
      await result.current.flush().catch(() => undefined);
    });

    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(ref.current.rows[0].sku?.id).toBe('theirs');
    expect(result.current.getHeld()).toEqual([]);
  });

  it('한 옵션이 어긋나서 멈춘 저장은 줄에 선 다음 저장이 남은 옵션을 이어서 보낸다', async () => {
    const { ref, result } = setup(
      [matching('var-1', null), matching('var-2', null)],
      false,
      ['a', 'b']
    );
    mockReadMatchings.mockResolvedValue({
      data: [matching('var-1', 'theirs')],
    });
    mockSaveMatchings.mockReset();
    mockSaveMatchings
      .mockRejectedValueOnce(
        Object.assign(new Error('conflict'), {
          statusCode: 409,
          response: {
            code: 'VARIANT_LINKS_CHANGED',
            message: 'conflict',
            errors: [
              {
                variantId: 'var-1',
                links: [{ skuId: 'theirs', quantity: 1 }],
              },
            ],
          },
        })
      )
      .mockResolvedValue({ data: [matching('var-2', 'mine')] });
    ref.current = {
      ...ref.current,
      rows: ref.current.rows.map((row) => ({
        ...row,
        sku: { id: 'mine', name: 'mine' },
      })),
    };
    act(() => result.current.schedule());
    await act(() => result.current.flush().catch(() => undefined));

    expect(
      mockSaveMatchings.mock.calls.map(([{ items }]) =>
        items.map(({ variantId }: { variantId: string }) => variantId)
      )
    ).toEqual([['var-1', 'var-2'], ['var-2']]);
    expect(result.current.getHeld()).toEqual(['links']);
    expect(result.current.state).toBe('idle');
  });
});

describe('편집 화면을 떠나면', () => {
  it('기다리던 저장을 보내지 않는다', async () => {
    const { ref, result, unmount } = setup();
    jest.useFakeTimers();
    editPrice(ref);
    act(() => result.current.schedule());
    unmount();
    result.current.schedule();
    await jest.advanceTimersByTimeAsync(5000);
    jest.useRealTimers();

    expect(mockReplaceRules).not.toHaveBeenCalled();
  });

  it('이미 보낸 저장이 끝날 때까지 같은 상품을 다시 읽는 쪽이 기다린다', async () => {
    const { ref, result, unmount } = setup();
    let finish: () => void = () => undefined;
    mockReplaceRules.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ basePriceRules: [], membershipPriceRules: [] });
        })
    );
    editPrice(ref);
    act(() => result.current.schedule());
    const flushed = result.current.flush().catch(() => undefined);
    await waitFor(() => expect(mockReplaceRules).toHaveBeenCalled());
    unmount();

    const read = jest.fn();
    const waited = waitForWrites('m-1').then(read);
    await waitForWrites('m-2');
    expect(read).not.toHaveBeenCalled();

    finish();
    await flushed;
    await waited;
    expect(read).toHaveBeenCalled();
  });

  it('이름이 같은 재고를 찾는 동안 떠나면 재고를 만들지 않는다', async () => {
    const { result, unmount } = setup(UNLINKED);
    const { held, release } = hold();
    const search = jest.fn(() => held);
    mockOnSearch = search;
    const creating = result.current.createSkus([
      { rowKey: 'single', sku: { name: '젤' } },
    ]);
    await waitFor(() => expect(search).toHaveBeenCalled());

    unmount();
    release();

    expect(await creating).toMatchObject({ status: 'refused' });
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(result.current.getUnknownRows().size).toBe(0);
  });

  it('저장하는 중에 떠나면 시작한 저장은 끝까지 마치고, 다시 읽는 쪽은 그 뒤를 기다린다', async () => {
    const { ref, result, unmount } = setup();
    const { held, release } = hold();
    editPrice(ref);
    ref.current = { ...ref.current, basics: { name: '새 이름' } };
    mockUpdateVersion.mockImplementation(() =>
      held.then(() => ({ ...VERSION, name: '새 이름' }))
    );
    act(() => result.current.schedule());
    const saving = result.current.flush().catch(() => undefined);
    await waitFor(() => expect(mockUpdateVersion).toHaveBeenCalledTimes(1));

    unmount();
    const read = jest.fn();
    const waited = waitForWrites('m-1').then(read);
    expect(read).not.toHaveBeenCalled();
    release();
    await saving;
    await waited;

    expect(mockUpdateVersion).toHaveBeenCalledTimes(1);
    expect(mockReplaceRules).toHaveBeenCalledTimes(1);
    expect(mockReplaceRules.mock.invocationCallOrder[0]).toBeLessThan(
      read.mock.invocationCallOrder[0]
    );
  });

  it('떠난 뒤에는 따로 보내는 요청도 시작하지 않는다', async () => {
    const { result, unmount } = setup();
    const request = jest.fn(async () => undefined);
    unmount();

    await expect(result.current.sendWrite(request)).rejects.toThrow(
      WriteBlocked
    );
    await expect(result.current.sendOverOwner(request)).rejects.toThrow(
      WriteBlocked
    );
    expect(request).not.toHaveBeenCalled();
  });

  it('두 번 붙은 화면은 떠난 것으로 보지 않는다', async () => {
    const { ref, result } = setup(null, false, [], 'me', StrictMode);
    editPrice(ref);
    act(() => result.current.schedule());

    await act(() => result.current.flush());

    expect(mockReplaceRules).toHaveBeenCalledTimes(1);
  });
});
