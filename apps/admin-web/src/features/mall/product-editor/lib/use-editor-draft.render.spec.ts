/** @jest-environment jsdom */

import { randomUUID } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { BulkUpsertMatchingItemDto } from '@/lib/types/dto/matching';
import {
  removeValue,
  undoStructure,
  type Options,
} from '../model/option-edits';
import { useEditorDraft } from './use-editor-draft';
import { useEditorSave } from './use-editor-save';
import { loadedFixture, versionFixture } from './version.fixture';

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const mockUpdateVersion = jest.fn<Promise<unknown>, [unknown]>();
const mockSaveMatchings = jest.fn();
const mockReadMatchings = jest.fn();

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
  useCreateMasterDraftVersion: () => ({ mutateAsync: jest.fn() }),
  useUpdateMasterVersion: () => ({ mutateAsync: mockUpdateVersion }),
  useBulkUpdateDraftVariants: () => ({ mutateAsync: jest.fn() }),
  useReplaceVersionPricingRules: () => ({ mutateAsync: jest.fn() }),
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
      recover: draft.recover,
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

it('찾은 재고는 연결하지 않은 줄과 잠시 지운 줄에만 넣는다', () => {
  const { result } = setup();
  act(() => {
    result.current.update((draft) => {
      const [first, second] = draft.rows;
      const gone = { ...second, sku: null, bundle: null };

      return {
        ...draft,
        rows: [{ ...first, sku: { id: 'mine', name: '고른 재고' } }],
        gone: new Map([[second.key, { row: gone, basis: gone }]]),
      };
    });
  });
  const links = {
    sku: { id: 'made', name: '새 재고' },
    bundle: null,
    quantityPerSale: 2,
  };
  const policy = loadedFixture().matchings?.[0].stockPolicy ?? {
    preStockSellable: false,
    alwaysSellableZeroStock: false,
  };
  const found = { links, before: policy, policy };
  act(() =>
    result.current.recover(
      new Map([
        ['var-1', found],
        ['var-2', found],
      ])
    )
  );

  expect(result.current.draft.rows[0].sku?.id).toBe('mine');
  expect([...result.current.draft.gone.values()][0].row).toMatchObject(links);
});

describe('만드는 중인 재고', () => {
  function unlinked() {
    const loaded = loadedFixture();
    loaded.matchings?.forEach((item) => {
      item.matching = null;
    });

    return loaded;
  }

  function linkedItem(variantId: string) {
    const [item] = loadedFixture().matchings ?? [];

    return {
      ...item,
      variantId,
      matching: item.matching && {
        ...item.matching,
        variantId,
        links: [{ skuId: 'made', skuName: '새 재고', quantity: 1 }],
      },
    };
  }

  function requestFor(rowKey: string) {
    return [
      { rowKey, sku: { name: '새 재고', stockType: 'infinite' as const } },
    ];
  }

  beforeEach(() => jest.resetAllMocks());

  it('확인하지 못한 사이 지운 옵션을, 확인한 뒤 되돌려도 연결이 남는다', async () => {
    const { result } = setup(unlinked());
    const { rows, groups } = result.current.draft;
    mockSaveMatchings.mockRejectedValueOnce(new Error('timeout'));

    await act(async () => {
      expect(
        await result.current.createSkus(requestFor(rows[1].key))
      ).toMatchObject({ status: 'unknown' });
    });

    const before: Options = result.current.draft;
    const after = removeValue(
      before,
      groups[0].clientId,
      groups[0].values[1].clientId
    );
    act(() => result.current.update((draft) => ({ ...draft, ...after })));

    const full = versionFixture();
    const [group] = full.optionGroups;
    mockSaveMatchings.mockResolvedValueOnce({ data: [linkedItem('var-2')] });
    mockUpdateVersion.mockResolvedValueOnce({
      ...full,
      optionGroups: [{ ...group, values: group.values.slice(0, 1) }],
      variants: full.variants.slice(0, 1),
    });
    await act(async () => {
      expect(await result.current.recheckSkus()).toBe(true);
    });
    expect(result.current.draft.gone.size).toBe(0);

    act(() =>
      result.current.update((draft) => {
        const undone = undoStructure(draft, before, after);

        return 'reason' in undone ? draft : { ...draft, ...undone };
      })
    );
    expect(result.current.draft.rows[1].sku?.id).toBe('made');

    mockUpdateVersion.mockResolvedValueOnce({
      ...full,
      optionGroups: [
        {
          ...group,
          values: group.values.map((value, index) =>
            index === 1 ? { ...value, id: 'v-new' } : value
          ),
        },
      ],
      variants: full.variants.map((variant, index) =>
        index === 1
          ? {
              ...variant,
              id: 'var-new',
              optionValues: [{ id: 'v-new', optionGroupId: 'g-1' }],
            }
          : variant
      ),
    });
    mockSaveMatchings.mockReset();
    mockSaveMatchings.mockResolvedValue({ data: [linkedItem('var-new')] });
    await act(async () => {
      result.current.schedule();
      await result.current.flush();
    });

    expect(
      mockSaveMatchings.mock.calls.flatMap(([{ items }]) => items)
    ).toEqual([
      expect.objectContaining({
        variantId: 'var-new',
        links: [{ skuId: 'made', quantity: 1 }],
      }),
    ]);
  });

  it('만드는 동안 같은 줄을 고쳐 예약한 저장은 새 연결과 함께 나간다', async () => {
    const { result } = setup(unlinked());
    const [{ key }] = result.current.draft.rows;
    let finish: () => void = () => undefined;
    mockSaveMatchings.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ data: [linkedItem('var-1')] });
      })
    );
    mockSaveMatchings.mockImplementation(
      async ({ items }: { items: BulkUpsertMatchingItemDto[] }) => ({
        data: items.map(({ variantId, policy }) => {
          const item = linkedItem(variantId);

          return { ...item, stockPolicy: { ...item.stockPolicy, ...policy } };
        }),
      })
    );

    await act(async () => {
      const job = result.current.createSkus(requestFor(key));
      await waitFor(() => expect(mockSaveMatchings).toHaveBeenCalledTimes(1));
      result.current.update((draft) => ({
        ...draft,
        rows: draft.rows.map((row) =>
          row.key === key ? { ...row, discontinuing: true } : row
        ),
      }));
      result.current.schedule();
      const flushed = result.current.flush();
      finish();
      await job;
      await flushed;
    });

    const later = mockSaveMatchings.mock.calls
      .slice(1)
      .flatMap(([{ items }]) => items);

    expect(later.length).toBeGreaterThan(0);
    later.forEach((item) =>
      expect(item).toMatchObject({
        links: [{ skuId: 'made', quantity: 1 }],
        policy: { discontinuing: true },
      })
    );
  });
});
