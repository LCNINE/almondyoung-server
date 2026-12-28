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
  useDeleteDraftProductVersion: () => ({ mutateAsync: jest.fn() }),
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
      viewOnly: null,
      getForm: draft.getForm,
      updateForm: draft.updateForm,
      markGone: draft.markGone,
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

describe.each([
  ['판매 중인 상품', { id: 'ver-live', status: 'active' as const }],
  ['작성자가 없는 드래프트', { draftOwnerId: null }],
])('%s 을 처음 고치면', (_name, overrides) => {
  const opened = loadedFixture({ version: versionFixture(overrides) });

  function open(change: Parameters<typeof versionFixture>[0] = {}) {
    mockUpdateVersion.mockReset();
    mockUpdateVersion.mockResolvedValue(versionFixture());
    mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
    mockCreateDraft.mockResolvedValue({ id: 'ver-2', draftOwnerId: 'me' });
    jest
      .mocked(products.versions.getById)
      .mockImplementation(async (_masterId, id) =>
        id === opened.version.id
          ? versionFixture({ ...overrides, draftOwnerId: 'me', ...change })
          : versionFixture({ id })
      );
    jest
      .mocked(products.pricing.versions.getRules)
      .mockResolvedValue(
        opened.rules ?? { basePriceRules: [], membershipPriceRules: [] }
      );
    mockReadMatchings.mockResolvedValue({ data: opened.matchings });

    const isLive = opened.version.status === 'active';
    const { result } = setup(isLive ? { ...opened, live: opened } : opened);
    act(() => {
      result.current.update((draft) => ({
        ...draft,
        info: { ...draft.info, name: '내 이름' },
      }));
      result.current.schedule();
    });

    return result;
  }

  it('연 내용 그대로면 고친 칸만 보내고 나머지는 그대로 둔다', async () => {
    const result = open();
    const edited = result.current.draft;

    await act(() => result.current.flush().catch(() => undefined));

    expect(result.current.getContentChange()).toBeNull();
    expect(mockUpdateVersion.mock.calls).toEqual([
      [expect.objectContaining({ dto: { name: '내 이름' } })],
    ]);
    expect(result.current.draft).toEqual(edited);
  });

  it('고치지 않은 칸 하나만 달라졌어도 아무것도 보내지 않고, 고친 내용은 남긴다', async () => {
    const result = open({ brand: '남의 브랜드' });
    const edited = result.current.draft;

    await act(async () => {
      await expect(result.current.flush()).rejects.toThrow();
    });

    expect(result.current.getContentChange()).toBe('edited');
    expect(mockUpdateVersion).not.toHaveBeenCalled();
    expect(result.current.draft).toEqual(edited);
    expect(result.current.state).toBe('error');
  });
});
