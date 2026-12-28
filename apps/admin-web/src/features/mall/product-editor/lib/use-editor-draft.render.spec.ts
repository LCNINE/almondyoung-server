/** @jest-environment jsdom */

import { randomUUID } from 'node:crypto';
import { act, renderHook } from '@testing-library/react';
import { products } from '@/lib/api/domains';
import { useEditorDraft } from './use-editor-draft';
import { useEditorSave } from './use-editor-save';
import { loadedFixture, versionFixture } from './version.fixture';

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const mockCreateDraft = jest.fn();
const mockUpdateVersion = jest.fn<Promise<unknown>, [unknown]>();
const mockSaveMatchings = jest.fn();
const mockReadMatchings = jest.fn();
const mockTakeOver = jest.fn();
const mockReplaceRules = jest.fn();

jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'me' } }),
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: {
    searchAdvanced: async ({ q }: { q: string }) => ({
      items: [],
      total: 0,
      q,
    }),
  },
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: { getById: jest.fn() },
    pricing: { versions: { getRules: jest.fn() } },
  },
}));
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: () => ({ status: 'ready', allowed: true }),
}));
jest.mock('@/lib/services/inventory/mutations', () => ({
  useCreateSku: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('@/lib/services/products/mutations', () => ({
  useCreateMasterDraftVersion: () => ({ mutateAsync: mockCreateDraft }),
  useTakeOverDraftVersion: () => ({ mutateAsync: mockTakeOver }),
  useUpdateMasterVersion: () => ({ mutateAsync: mockUpdateVersion }),
  useBulkUpdateDraftVariants: () => ({ mutateAsync: jest.fn() }),
  useReplaceVersionPricingRules: () => ({ mutateAsync: mockReplaceRules }),
}));
jest.mock('@/lib/services/matching/mutations', () => ({
  useUpdateVariantStockPolicy: () => ({ mutateAsync: jest.fn() }),
  useBulkUpsertVariantMatching: () => ({ mutateAsync: mockSaveMatchings }),
}));
jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: {
    getVariantMatchingBatch: (dto: unknown) => mockReadMatchings(dto),
  },
}));

function setup(loaded = loadedFixture()) {
  return renderHook(() => {
    const draft = useEditorDraft(loaded);
    const save = useEditorSave({
      masterId: 'm-1',
      versionId: 'ver-1',
      loaded,
      getForm: draft.getForm,
      updateForm: draft.updateForm,
      markGone: draft.markGone,
      followVersion: draft.followVersion,
      followDraft: draft.followDraft,
      reportNewSkus: () => undefined,
    });

    return { ...draft, ...save };
  });
}

it('저장하는 동안 고친 것은 남고, 이어서 저장한다', async () => {
  let finish: () => void = () => undefined;
  mockUpdateVersion.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(versionFixture({ name: '첫 이름' }));
    })
  );
  mockUpdateVersion.mockResolvedValueOnce(
    versionFixture({ name: '둘째 이름' })
  );
  const { result } = setup();

  function edit(name: string, photos: string[]) {
    act(() => {
      result.current.update((draft) => ({
        ...draft,
        photos,
        info: { ...draft.info, name },
      }));
      result.current.schedule();
    });
  }

  edit('첫 이름', ['p1', 'p2', 'p3']);
  let flushed: Promise<void> = Promise.resolve();
  await act(async () => {
    flushed = result.current.flush();
    await Promise.resolve();
  });
  edit('둘째 이름', ['p2', 'p1', 'p3']);

  await act(async () => {
    finish();
    await flushed;
  });

  expect(mockUpdateVersion.mock.calls.map(([call]) => call)).toEqual([
    { masterId: 'm-1', versionId: 'ver-1', dto: { name: '첫 이름' } },
    {
      masterId: 'm-1',
      versionId: 'ver-1',
      dto: {
        name: '둘째 이름',
        thumbnailFileId: 'p2',
        additionalImageFileIds: ['p1', 'p3'],
      },
    },
  ]);
  expect(result.current.draft.info.name).toBe('둘째 이름');
  expect(result.current.draft.photos).toEqual(['p2', 'p1', 'p3']);
  expect(result.current.state).toBe('saved');
});

describe('판매 중인 상품을 연 뒤 다른 직원이 그 상품을 바꿨으면', () => {
  const category = versionFixture().categories[0];
  const live = loadedFixture({
    version: versionFixture({ id: 'ver-live', status: 'active' }),
  });
  const draftOf = (overrides: Parameters<typeof versionFixture>[0]) =>
    versionFixture({ id: 'ver-draft', ...overrides });

  function open(fresh: ReturnType<typeof draftOf>) {
    mockUpdateVersion.mockReset();
    mockUpdateVersion.mockResolvedValue(fresh);
    mockCreateDraft.mockResolvedValue({ id: 'ver-draft', draftOwnerId: 'me' });
    jest.mocked(products.versions.getById).mockResolvedValue(fresh);
    jest
      .mocked(products.pricing.versions.getRules)
      .mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });

    return setup({ ...live, live }).result;
  }

  async function edit(
    result: ReturnType<typeof open>,
    change: Parameters<typeof result.current.update>[0]
  ) {
    act(() => {
      result.current.update(change);
      result.current.schedule();
    });
    await act(() => result.current.flush());
  }

  it('고치지 않은 칸은 새 드래프트의 값을 따르고, 고친 칸만 보낸다', async () => {
    const result = open(
      draftOf({
        brand: '새 브랜드',
        isVisibleToMembersOnly: true,
        description: '새 설명',
        images: [],
      })
    );

    await edit(result, (draft) => ({
      ...draft,
      info: { ...draft.info, name: '새 이름' },
    }));

    expect(mockUpdateVersion.mock.calls).toEqual([
      [{ masterId: 'm-1', versionId: 'ver-draft', dto: { name: '새 이름' } }],
    ]);
    expect(result.current.draft).toMatchObject({
      info: {
        name: '새 이름',
        brand: '새 브랜드',
        isVisibleToMembersOnly: true,
      },
      photos: [],
      description: '새 설명',
    });
  });

  it('같은 칸을 둘 다 고쳤으면 내가 고친 값을 두고, 카테고리는 대표와 함께 하나로 본다', async () => {
    const other = { ...category, id: 'cat-2' };
    const result = open(draftOf({ name: '남의 이름', categories: [other] }));

    await edit(result, (draft) => ({
      ...draft,
      info: {
        ...draft.info,
        name: '내 이름',
        categoryIds: ['cat-1', 'cat-3'],
      },
    }));

    expect(mockUpdateVersion.mock.calls[0]).toEqual([
      {
        masterId: 'm-1',
        versionId: 'ver-draft',
        dto: {
          name: '내 이름',
          categoryIds: ['cat-1', 'cat-3'],
          primaryCategoryId: 'cat-1',
        },
      },
    ]);
  });

  it('판매 중인 이름도 새로 읽은 값으로 견준다', async () => {
    const result = open(draftOf({ name: '남의 이름' }));

    await edit(result, (draft) => ({
      ...draft,
      info: { ...draft.info, brand: '내 브랜드' },
    }));

    expect(result.current.draft.info.name).toBe('남의 이름');
    expect(result.current.getLive()?.version.name).toBe('남의 이름');
  });
});

describe('작성자가 없는 드래프트를 연 뒤 다른 직원이 그 드래프트를 바꿨으면', () => {
  const opened = loadedFixture({
    version: versionFixture({ draftOwnerId: null }),
  });

  function open(overrides: Parameters<typeof versionFixture>[0]) {
    const fresh = loadedFixture({ version: versionFixture(overrides) });
    const { rules } = fresh;
    const [first, second] = rules?.basePriceRules ?? [];
    mockUpdateVersion.mockReset();
    mockUpdateVersion.mockResolvedValue(fresh.version);
    mockReplaceRules.mockReset();
    mockReplaceRules.mockResolvedValue({
      basePriceRules: [],
      membershipPriceRules: [],
    });
    mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
    jest.mocked(products.versions.getById).mockResolvedValue(fresh.version);
    jest.mocked(products.pricing.versions.getRules).mockResolvedValue({
      basePriceRules: [first, { ...second, operationValue: 7000 }],
      membershipPriceRules: [],
    });
    mockReadMatchings.mockResolvedValue({
      data: fresh.matchings?.map((item) => ({
        ...item,
        matching: item.matching && {
          ...item.matching,
          links: [{ skuId: 'sku-theirs', skuName: '남의 재고', quantity: 4 }],
        },
      })),
    });

    return setup(opened).result;
  }

  async function edit(
    result: ReturnType<typeof open>,
    change: Parameters<typeof result.current.update>[0]
  ) {
    act(() => {
      result.current.update(change);
      result.current.schedule();
    });
    await act(() => result.current.flush());
  }

  it('고치지 않은 칸은 새로 읽은 값을 따르고, 고친 칸만 보낸다', async () => {
    const result = open({ brand: '새 브랜드', images: [] });

    await edit(result, (draft) => ({
      ...draft,
      info: { ...draft.info, name: '내 이름' },
      rows: draft.rows.map((row, index) =>
        index === 0 ? { ...row, price: 1500 } : row
      ),
    }));

    expect(mockTakeOver).toHaveBeenCalledTimes(1);
    expect(mockUpdateVersion.mock.calls).toEqual([
      [{ masterId: 'm-1', versionId: 'ver-1', dto: { name: '내 이름' } }],
    ]);
    expect(result.current.draft).toMatchObject({
      info: { name: '내 이름', brand: '새 브랜드' },
      photos: [],
      rows: [
        { price: 1500, sku: { id: 'sku-theirs' }, quantityPerSale: 4 },
        { price: 7000, sku: { id: 'sku-theirs' }, quantityPerSale: 4 },
      ],
    });
    expect(
      mockReplaceRules.mock.calls[0][0].dto.basePriceRules.map(
        (rule: { operationValue: number }) => rule.operationValue
      )
    ).toEqual([1500, 7000]);
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(result.current.overlap.overwritten).toEqual([]);
  });

  it('둘 다 고친 칸은 내 값을 두고 어느 칸인지 알려 준다', async () => {
    const result = open({ name: '남의 이름', brand: '새 브랜드' });

    await edit(result, (draft) => ({
      ...draft,
      info: { ...draft.info, name: '내 이름' },
      rows: draft.rows.map((row, index) =>
        index === 1 ? { ...row, price: 2500 } : row
      ),
    }));

    expect(result.current.draft.info.name).toBe('내 이름');
    expect(result.current.overlap.overwritten).toEqual([
      '상품명',
      '값2 판매가',
    ]);
  });
});
