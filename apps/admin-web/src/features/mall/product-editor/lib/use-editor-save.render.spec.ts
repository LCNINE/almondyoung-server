/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import type { MasterVersionDetailDto } from '@/lib/services/products/products-detail.types';
import type { EditorForm } from './save-plan';
import { useEditorSave } from './use-editor-save';

let mockDenied: string[] = [];
let mockStatus = 'ready';
const mockUpdateVersion = jest.fn();
const mockUpdateVariants = jest.fn();
const mockReplaceRules = jest.fn();
const mockSaveMatchings = jest.fn();

jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: { getById: jest.fn() },
    pricing: { versions: { getRules: jest.fn() } },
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

jest.mock('@/lib/services/products/mutations', () => ({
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
  useBulkUpsertVariantMatching: Object.assign(
    () => ({ mutateAsync: mockSaveMatchings }),
    { permission: ['order.matching.write'] }
  ),
}));

const VERSION: MasterVersionDetailDto = {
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
  draftOwnerId: null,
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

function setup() {
  const ref: { current: EditorForm } = {
    current: {
      basics: { name: '젤' },
      groups: [],
      rows: [
        {
          key: 'single',
          variantId: 'var-1',
          label: '',
          price: null,
          membershipPrice: null,
          sku: null,
          bundle: null,
          quantityPerSale: 1,
          saleMode: 'backorder',
          date: null,
          discontinuing: false,
          active: true,
        },
      ],
    },
  };
  const { result, rerender } = renderHook(() =>
    useEditorSave({
      masterId: 'm-1',
      versionId: 'ver-1',
      loaded: {
        version: VERSION,
        rules: { basePriceRules: [], membershipPriceRules: [] },
        matchings: null,
      },
      getForm: () => ref.current,
      markGone: () => () => undefined,
      updateForm: (update) => {
        ref.current = update(ref.current);
      },
    })
  );

  return { ref, result, rerender };
}

beforeEach(() => {
  mockDenied = [];
  mockStatus = 'ready';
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

it('가격 권한이 없으면 가격을 보내지 않고 저장은 성공한다', async () => {
  mockDenied = ['catalog.price.write'];
  const { ref, result } = setup();
  editPrice(ref);
  act(() => result.current.schedule());

  await act(() => result.current.flush());

  expect(mockReplaceRules).not.toHaveBeenCalled();
  expect(result.current.state).toBe('saved');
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
