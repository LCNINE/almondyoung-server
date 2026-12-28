/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { StrictMode } from 'react';
import { toast } from 'sonner';
import { products } from '@/lib/api/domains';
import { matchingClient } from '@/lib/api/domains/matching/matching.client';
import { guardedNavigate, navigateTo } from '@/lib/navigation-guard';
import { inheritMatchings } from '../lib/load-editor';
import { undoToast } from '../lib/undo-toast.fixture';
import {
  isStoredPolicy,
  writeServerPolicy,
} from '../lib/server-policy.fixture';
import type {
  BulkUpsertMatchingItemDto,
  HeldStockChangeDto,
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type { BulkUpdateProductVariantDto } from '@/lib/services/products/products-detail.types';
import type { MasterVersionDto } from '@/lib/types/dto/products';
import type { LoadedEditor, LoadedVersion } from '../lib/save-plan';
import { showVersion } from '../lib/version-address';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { BLOCK_REASONS } from '../lib/editor-saver';
import { ProductEditor } from './index';

let mockMe = 'me';
let mockDenied: string[] = [];

function mockIsDenied(actions: { permission: string[] }[]): boolean {
  return actions.some(({ permission }) =>
    permission.some((key) => mockDenied.includes(key))
  );
}

const mockPublish = jest.fn();
const mockCreateDraft = jest.fn();
const mockDeleteDraft = jest.fn();
const mockTakeOver = jest.fn();
const mockUpdateVersion = jest.fn();
const mockUpdateStatuses = jest.fn();
const mockReplaceRules = jest.fn();
const mockSaveMatchings = jest.fn();
const mockPush = jest.fn();
const mockRefresh = jest.fn();
const reopen = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockPush,
    refresh: jest.fn(),
  }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: mockMe } }),
}));
jest.mock('@/lib/services/users/queries', () => ({
  useStaffNames: () => ({ data: new Map([['staff-1', '김직원']]) }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: (...actions: { permission: string[] }[]) => ({
    status: 'ready',
    allowed: !mockIsDenied(actions),
  }),
  usePermissionCheck: () => ({
    canRun: (...actions: { permission: string[] }[]) => !mockIsDenied(actions),
    blockedReason: (...actions: { permission: string[] }[]) =>
      mockIsDenied(actions) ? '권한 없음' : null,
  }),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: {
      listByMaster: jest.fn(),
      getById: jest.fn(),
      getAddons: jest.fn(),
    },
    pricing: {
      versions: { getRules: jest.fn(), getQuantityDiscount: jest.fn() },
    },
  },
}));
jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: { getVariantMatchingBatch: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: jest.fn() },
}));
jest.mock('@/lib/services/products/mutations', () => {
  const mutation = (run: () => jest.Mock) =>
    Object.assign(() => ({ mutateAsync: run(), isPending: false }), {
      permission: ['catalog.product.write'],
    });

  return {
    useRefreshProductVersion: () => mockRefresh,
    usePublishProductVersion: mutation(() => mockPublish),
    useCreateMasterDraftVersion: mutation(() => mockCreateDraft),
    useDeleteDraftProductVersion: mutation(() => mockDeleteDraft),
    useTakeOverDraftVersion: mutation(() => mockTakeOver),
    useUpdateMasterVersion: mutation(() => mockUpdateVersion),
    useBulkUpdateDraftVariants: mutation(() => mockUpdateStatuses),
    useReplaceVersionPricingRules: Object.assign(
      () => ({ mutateAsync: mockReplaceRules }),
      { permission: ['catalog.price.write'] }
    ),
  };
});
jest.mock('@/lib/services/matching/mutations', () => ({
  useBulkUpsertVariantMatching: Object.assign(
    () => ({ mutateAsync: mockSaveMatchings }),
    { permission: ['order.matching.write'] }
  ),
}));
jest.mock('@/lib/services/inventory/mutations', () => ({
  useCreateSku: Object.assign(() => ({ mutateAsync: jest.fn() }), {
    permission: ['inventory.master.write'],
  }),
}));
jest.mock('../components/category-picker', () => ({
  CategoryPicker: () => null,
}));
jest.mock('../components/shipping-section', () => ({
  ShippingSection: () => null,
}));
jest.mock('../components/more-settings', () => ({
  MoreSettings: () => null,
}));
jest.mock('../../products-detail/components/description', () => ({
  ProductDescriptionCard: () => null,
}));

const versions = jest.mocked(products.versions);
const pricing = jest.mocked(products.pricing.versions);
const readMatchings = jest.mocked(matchingClient.getVariantMatchingBatch);
const active: LoadedVersion = loadedFixture({
  version: versionFixture({ id: 'ver-live', status: 'active' }),
});
const draftVersion = versionFixture({
  id: 'ver-draft',
  parentVersionId: 'ver-live',
});

function node(
  id: string,
  status: MasterVersionDto['status']
): MasterVersionDto {
  return {
    id,
    masterId: 'm-1',
    version: 1,
    status,
    name: '젤 네일',
    parentVersionId: null,
    children: [],
    createdAt: '',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
}

let tree: MasterVersionDto[] = [];
let stored: Map<string, VariantMatchingBatchItemDto>;

function sell(id: string) {
  tree = [
    node(id, 'active'),
    ...tree
      .filter((version) => version.id !== id)
      .map((version) => ({
        ...version,
        status:
          version.status === 'active' ? ('inactive' as const) : version.status,
      })),
  ];
}

function addDraft(id = 'ver-draft') {
  tree = [
    ...tree,
    {
      ...node(id, 'draft'),
      parentVersionId: 'ver-live',
      draftOwnerId: 'me',
    },
  ];
}

function readStored(variantId: string): VariantMatchingBatchItemDto {
  const item = stored.get(variantId);

  if (item) {
    return item;
  }

  return {
    variantId,
    exists: true,
    matching: null,
    projection: null,
    stockPolicy: {
      preStockSellable: true,
      alwaysSellableZeroStock: false,
      availabilityOverride: null,
    },
  };
}

function store(
  { variantId, links, policy }: BulkUpsertMatchingItemDto,
  isPolicyWrite = false
) {
  const before = readStored(variantId);
  const stockPolicy = writeServerPolicy(before.stockPolicy, policy);
  const hasRow = before.matching || links.length > 0;
  const item: VariantMatchingBatchItemDto = {
    ...before,
    stockPolicy,
    matching: hasRow
      ? {
          variantId,
          status: links.length > 0 ? 'matched' : 'pending',
          stockPolicy,
          isGift: false,
          links: links.map(({ skuId = 'sku-new', quantity = 1 }) => ({
            skuId,
            quantity,
            skuName: '재고',
          })),
          createdAt: '',
          updatedAt: '',
        }
      : null,
  };
  stored.set(variantId, item);

  return item;
}

function mount(loaded: Partial<LoadedEditor> = {}) {
  return render(
    <StrictMode>
      <ProductEditor
        loaded={{ ...active, live: active, drafts: [], ...loaded }}
        onReopen={reopen}
        onDraft={(id) => showVersion('m-1', id)}
      />
    </StrictMode>
  );
}

function mountNewOptions() {
  const variants = draftVersion.variants.map((variant) => ({
    ...variant,
    id: `unlinked-${variant.id}`,
  }));
  const soldOnes = active.version.variants.map((variant) => ({
    ...variant,
    optionValues: variant.optionValues.map((value) => ({
      ...value,
      id: `sold-${value.id}`,
    })),
  }));
  mount({
    version: { ...draftVersion, variants },
    matchings: variants.map(({ id }) => readStored(id)),
    live: { ...active, version: { ...active.version, variants: soldOnes } },
  });

  return variants;
}

function editPrice(value = '1500') {
  const input = screen.getByLabelText('값1 판매가');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function editSaleMode() {
  fireEvent.change(screen.getByLabelText('값1 판매 방식'), {
    target: { value: 'soldOut' },
  });
}

async function openApply() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '쇼핑몰에 반영' }));
  });
}

function applyHeld(heldStock: HeldStockChangeDto[] = []) {
  heldStock.forEach(({ variantId, links, policy = {} }) =>
    store(
      {
        variantId,
        links: links ?? readStored(variantId).matching?.links ?? [],
        policy,
      },
      links === undefined
    )
  );
}

function refuse(code: string, message: string, errors?: unknown[]) {
  return Object.assign(new Error(message), {
    response: { status: 409, data: { code, message, errors } },
  });
}

function isApplied({
  variantId,
  links,
  policy = {},
}: Omit<HeldStockChangeDto, 'expected'>) {
  const stored = readStored(variantId);
  const toKey = (list: { skuId: string; quantity: number }[]) =>
    list.map(({ skuId, quantity }) => `${skuId}:${quantity}`).join();

  return (
    (!links || toKey(links) === toKey(stored.matching?.links ?? [])) &&
    Object.entries(policy).every(
      ([key, value]) =>
        (Object.entries(stored.stockPolicy).find(
          ([name]) => name === key
        )?.[1] ?? null) === value
    )
  );
}

function corePublish({
  versionId,
  expectedActiveVersionId,
  heldStock = [],
}: {
  versionId: string;
  expectedActiveVersionId?: string | null;
  heldStock?: HeldStockChangeDto[];
}) {
  const activeId = tree.find((version) => version.status === 'active')?.id;
  const status = tree.find((version) => version.id === versionId)?.status;

  if (!status) {
    throw refuse('VERSION_DELETED', '삭제된 상품이라 반영하지 않았습니다.');
  }

  if (status === 'inactive') {
    throw refuse(
      'VERSION_REPLACED',
      '반영된 뒤 다른 버전으로 바뀌어 다시 반영하지 않았습니다.'
    );
  }

  if (activeId === versionId) {
    const missing = heldStock.filter((change) => !isApplied(change));

    if (missing.length > 0) {
      throw refuse(
        'HELD_STOCK_NOT_APPLIED',
        '들어가지 않은 옵션이 있어요',
        missing.map(({ variantId: id }) => ({ variantId: id }))
      );
    }

    return;
  }

  if (activeId !== expectedActiveVersionId) {
    throw refuse(
      'ACTIVE_VERSION_CHANGED',
      '활성 버전이 변경되어 발행하지 않았습니다.'
    );
  }

  const changed = heldStock.filter(
    ({ variantId, expected }) => !isApplied({ variantId, ...expected })
  );

  if (changed.length > 0) {
    throw refuse(
      'HELD_STOCK_CHANGED',
      '그사이 바뀐 옵션이 있어요',
      changed.map(({ variantId: id }) => ({ variantId: id }))
    );
  }

  applyHeld(heldStock);
  sell(versionId);
}

async function pick(name: RegExp) {
  const next = screen.getByRole('button', { name: '고른 값으로 계속하기' });

  expect(next).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('radio', { name }));
  await act(async () => {
    fireEvent.click(next);
  });
}

async function confirm(times = 1, name = '반영하기') {
  const button = await screen.findByRole('button', { name });
  await act(async () => {
    for (let count = 0; count < times; count += 1) {
      fireEvent.click(button);
    }
  });
}

function guarded(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  jest.resetAllMocks();
  mockMe = 'me';
  mockDenied = [];
  window.history.replaceState(null, '', '/mall/products-list/m-1');
  tree = [];
  stored = new Map(active.matchings?.map((item) => [item.variantId, item]));
  sell('ver-live');
  versions.listByMaster.mockImplementation(async () => tree);
  versions.getById.mockImplementation(async (_masterId, id) =>
    id === 'ver-live' ? active.version : draftVersion
  );
  versions.getAddons.mockResolvedValue([]);
  pricing.getQuantityDiscount.mockResolvedValue(null);
  pricing.getRules.mockResolvedValue({
    basePriceRules: active.rules?.basePriceRules ?? [],
    membershipPriceRules: [],
  });
  readMatchings.mockImplementation(async (ids) => ({
    data: ids.map(readStored),
  }));
  mockCreateDraft.mockImplementation(async () => {
    addDraft();

    return { id: 'ver-draft' };
  });
  mockUpdateVersion.mockResolvedValue(draftVersion);
  mockTakeOver.mockResolvedValue({ id: 'ver-draft', draftOwnerId: 'me' });
  mockUpdateStatuses.mockImplementation(
    async ({ dto }: { dto: BulkUpdateProductVariantDto }) => ({
      results: dto.updates.map(({ id }) => ({
        originalId: id,
        variantId: `copied-${id}`,
        cowed: true,
      })),
    })
  );
  mockReplaceRules.mockResolvedValue({
    basePriceRules: [],
    membershipPriceRules: [],
  });
  mockPublish.mockImplementation(async (request) => corePublish(request));
  mockSaveMatchings.mockImplementation(
    async ({ items }: { items: BulkUpsertMatchingItemDto[] }) => {
      const changed = items.flatMap((item) => {
        const { variantId, links, expectedLinks, expectedPolicy } = item;
        const { matching, stockPolicy } = readStored(variantId);
        const stored = matching?.links ?? [];
        const isPolicyFree =
          !expectedPolicy ||
          [item.policy, expectedPolicy].some((seen) =>
            isStoredPolicy(seen, stockPolicy)
          );
        const isFree = [links, expectedLinks ?? stored].some((seen) =>
          isApplied({
            variantId,
            links: seen.map(({ skuId = '', quantity = 1 }) => ({
              skuId,
              quantity,
            })),
          })
        );

        return isFree && isPolicyFree
          ? []
          : [{ variantId, links: stored, policy: stockPolicy }];
      });

      if (changed.length > 0) {
        throw refuse('VARIANT_LINKS_CHANGED', '바뀐 옵션이 있어요', changed);
      }

      return { data: items.map((item) => store(item)) };
    }
  );
});

afterEach(cleanup);

describe('판매 중 상품 고치기', () => {
  it('열기만 하면 드래프트를 만들지 않고, 바뀐 것이 없으면 반영하지 않는다', async () => {
    mount();
    expect(screen.getByText('판매 중')).toBeTruthy();
    expect(screen.getByText('쇼핑몰에 보이는 내용 그대로예요.')).toBeTruthy();
    expect(screen.queryByText('판매 시작')).toBeNull();

    await openApply();

    expect(await screen.findByText('바뀐 내용이 없어요')).toBeTruthy();
    expect(screen.queryByText('반영하기')).toBeNull();
    expect(mockCreateDraft).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('처음 고치면 드래프트를 하나 만들고 주소만 바꾼다', async () => {
    mount();
    const input = screen.getByLabelText('값1 판매가');
    editPrice();
    editPrice('1600');

    await waitFor(
      () => expect(window.location.search).toBe('?versionId=ver-draft'),
      { timeout: 2000 }
    );
    expect(mockCreateDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('값1 판매가')).toBe(input);
    expect(reopen).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        '바꾼 내용은 드래프트에 저장했어요. 쇼핑몰에는 아직 안 보여요.'
      )
    ).toBeTruthy();
  });

  it('새 값 아래에 판매 중인 옛 값을 보여 준다', async () => {
    mount();
    editPrice();
    editSaleMode();

    const olds = screen.getAllByText('이전 값').map((label) => ({
      text: label.parentElement?.textContent,
      isStruck: label.parentElement?.querySelector('s') !== null,
    }));

    expect(olds).toEqual([
      { text: '이전 값 1,000원', isStruck: true },
      { text: '이전 값 재고만큼만 판매', isStruck: true },
    ]);
    await waitFor(() => expect(mockReplaceRules).toHaveBeenCalled(), {
      timeout: 2000,
    });
  });

  it('판매 여부와 단종 예정도 옛 값을 보여 준다', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
    fireEvent.click(screen.getByLabelText('단종 예정 표시'));
    fireEvent.click(screen.getByRole('button', { name: '이 옵션 판매 안 함' }));

    expect(
      screen
        .getAllByText('이전 값')
        .map((label) => label.parentElement?.textContent)
    ).toEqual(['이전 값 판매', '이전 값 단종 예정 아님']);
    await waitFor(() => expect(mockCreateDraft).toHaveBeenCalled(), {
      timeout: 2000,
    });
  });

  it('드래프트를 만들지 못하면 쓴 값을 두고 다시 시도하게 한다', async () => {
    mockCreateDraft.mockRejectedValueOnce(new Error('timeout'));
    mount();
    editPrice();
    const retry = await screen.findByText('다시 시도', {}, { timeout: 2000 });
    expect(screen.getByText(/드래프트를 만들었는지 확인하지/)).toBeTruthy();
    expect(guarded()).toBe(true);

    await act(async () => {
      fireEvent.click(retry);
    });

    expect(mockCreateDraft).toHaveBeenCalledTimes(2);
    expect(mockReplaceRules).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: 'ver-draft' })
    );
  });

  it('드래프트를 만들었다는 응답만 끊겼으면 다시 시도할 때 그 드래프트를 쓴다', async () => {
    mockCreateDraft.mockImplementationOnce(async () => {
      addDraft();
      throw new Error('timeout');
    });
    mount();
    editPrice();
    const retry = await screen.findByText('다시 시도', {}, { timeout: 2000 });

    await act(async () => {
      fireEvent.click(retry);
    });

    expect(mockCreateDraft).toHaveBeenCalledTimes(1);
    expect(tree.filter(({ status }) => status === 'draft')).toHaveLength(1);
    expect(mockReplaceRules).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: 'ver-draft' })
    );
  });

  it('다시 확인하는 동안 드래프트가 만들어지면 그 드래프트를 연다', async () => {
    let finish: () => void = () => undefined;
    mockCreateDraft.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => {
            addDraft();
            resolve({ id: 'ver-draft' });
          };
        })
    );
    mount({ matchings: null, live: { ...active, matchings: null } });
    editPrice();
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하기' }));
    await waitFor(() => expect(mockCreateDraft).toHaveBeenCalled(), {
      timeout: 2000,
    });
    await act(async () => finish());

    await waitFor(() => expect(reopen).toHaveBeenCalledWith('ver-draft'));
  });

  it('다른 사람의 드래프트는 누구 것인지 알려 주고 보기만 하게 한다', () => {
    mount({
      drafts: [
        { ...node('ver-a', 'draft'), draftOwnerId: 'staff-1' },
        { ...node('ver-b', 'draft'), draftOwnerId: 'unknown' },
        { ...node('ver-c', 'draft'), draftOwnerId: 'me' },
        node('ver-d', 'draft'),
      ],
    });
    const names = screen
      .getAllByRole('link', { name: /젤 네일/ })
      .map((link) => link.textContent?.replace(/ \(.*\)$/, ''));

    expect(names).toEqual([
      '젤 네일 이어 쓰기',
      '젤 네일 이어 쓰기',
      '젤 네일 보기',
      '젤 네일 보기',
    ]);
    expect(screen.getByText(/김직원 님이 쓰는 중/)).toBeTruthy();
    expect(screen.getByText(/다른 사람이 쓰는 중/)).toBeTruthy();
  });

  describe('처음 고친 뒤 연 내용이 그 사이 달라진 것을 알면', () => {
    async function openChanged() {
      versions.getById.mockImplementation(async (_masterId, id) => ({
        ...(id === 'ver-draft' ? draftVersion : active.version),
        name: '남의 이름',
      }));
      mount();
      editPrice();
      await waitFor(() => expect(reopen).toHaveBeenCalled(), {
        timeout: 2000,
      });
      expect(reopen.mock.calls).toEqual([[null]]);
      expect(mockCreateDraft).toHaveBeenCalledTimes(1);
      expect(mockReplaceRules).not.toHaveBeenCalled();
      expect(mockUpdateVersion).not.toHaveBeenCalled();

      return jest.mocked(toast.error).mock.calls;
    }

    it('아무것도 저장하지 않고, 방금 만든 드래프트를 지운 뒤 판매 중인 상품을 다시 연다', async () => {
      mockDeleteDraft.mockResolvedValue({});
      const [[title, options]] = await openChanged();

      expect(mockDeleteDraft.mock.calls).toEqual([
        [{ masterId: 'm-1', versionId: 'ver-draft' }],
      ]);
      expect(title).toBe('그 사이 다른 곳에서 이 상품을 바꿨어요.');
      expect(options?.description).not.toMatch(/드래프트/);
      expect(screen.getByText('1,500원')).toBeTruthy();
    });

    it('방금 만든 드래프트를 지우지 못했으면 그렇다고 알리고 판매 중인 상품을 다시 연다', async () => {
      mockDeleteDraft.mockRejectedValue(new Error('timeout'));
      const [[, options]] = await openChanged();

      expect(options?.description).toMatch(
        /방금 만든 드래프트를 지우지 못해서 남아 있을 수 있어요\. 다시 연 화면 위쪽/
      );
    });

    it('그 사이 드래프트에 저장된 가격이 있으면 남겨 두고 어디서 볼 수 있는지 알린다', async () => {
      pricing.getRules.mockImplementation(async (id) => ({
        basePriceRules: (active.rules?.basePriceRules ?? []).map((rule) => ({
          ...rule,
          operationValue: id === 'ver-draft' ? 7000 : rule.operationValue,
        })),
        membershipPriceRules: [],
      }));
      const [[, options]] = await openChanged();

      expect(mockDeleteDraft).not.toHaveBeenCalled();
      expect(options?.description).toMatch(
        /방금 만든 드래프트는 지우지 않고 남겨 뒀어요\. 다시 연 화면 위쪽의 쓰던 드래프트에서 볼 수 있어요/
      );
    });

    it('방금 만든 드래프트를 그 사이 다른 직원이 이어받았으면 지우지 않는다', async () => {
      mockCreateDraft.mockImplementation(async () => {
        addDraft();
        tree = tree.map((version) =>
          version.id === 'ver-draft'
            ? { ...version, draftOwnerId: 'staff-1' }
            : version
        );

        return { id: 'ver-draft', draftOwnerId: 'me' };
      });
      const [[, options]] = await openChanged();

      expect(mockDeleteDraft).not.toHaveBeenCalled();
      expect(options?.description).toMatch(/남아 있을 수 있어요/);
    });
  });

  it('쓰던 드래프트를 다른 직원이 이어받았으면 저장을 멈추고, 쓴 값을 둔 채 다시 이어받게 한다', async () => {
    addDraft();
    mount({ version: draftVersion });
    mockReplaceRules.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        response: {
          status: 403,
          data: { code: 'DRAFT_OWNED_BY_OTHER', message: '거절' },
        },
      })
    );
    editPrice('1700');

    expect(
      await screen.findByText(
        '다른 직원이 이어서 작성하고 있어요.',
        {},
        { timeout: 2000 }
      )
    ).toBeTruthy();
    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.getByText('1,700원')).toBeTruthy();

    const sent = mockReplaceRules.mock.calls.length;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1200)));
    expect(mockReplaceRules).toHaveBeenCalledTimes(sent);

    tree = tree.map((version) =>
      version.id === 'ver-draft'
        ? { ...version, draftOwnerId: 'staff-1' }
        : version
    );
    mockTakeOver.mockResolvedValue({ id: 'ver-draft', draftOwnerId: 'me' });
    fireEvent.click(screen.getByRole('button', { name: '이어서 작성하기' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(
      /저장하지 못한 내용은 사라지고, 저장된 내용을 다시 불러와요/
    );
    await waitFor(() =>
      expect(dialog.textContent).toMatch(/김직원 님이 작성하고 있었어요/)
    );
    tree = tree.map((version) =>
      version.id === 'ver-draft'
        ? { ...version, draftOwnerId: 'third' }
        : version
    );
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: '이어서 작성하기' })
      );
    });

    expect(mockTakeOver).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-draft',
      expectedOwnerId: 'staff-1',
    });
    expect(reopen).toHaveBeenCalledWith('ver-draft');
    expect(mockReplaceRules).toHaveBeenCalledTimes(sent);
  });

  describe('드래프트 옵션의 연결이 그 사이 다른 곳에서 바뀌었으면', () => {
    const skuOf = (id: string) =>
      readStored(id).matching?.links?.map((link) => link.skuName);

    async function openConflict() {
      addDraft();
      const [first, second] = mountNewOptions();
      store({
        variantId: first.id,
        links: [{ skuId: 'theirs' }],
        policy: {},
      });
      for (const label of ['값1 판매가', '값2 판매가']) {
        fireEvent.change(screen.getByLabelText(label), {
          target: { value: '1000' },
        });
      }

      editSaleMode();
      fireEvent.change(screen.getByLabelText('값2 판매 방식'), {
        target: { value: 'soldOut' },
      });

      await screen.findByText(
        /그 사이 다른 곳에서 바뀐 값이 있어서 저장하지 않았어요/,
        {},
        { timeout: 2000 }
      );

      return { first, second };
    }

    it('줄에서 두 연결을 보이고 나머지는 저장하며, 고르기 전에는 반영을 막는다', async () => {
      const { first, second } = await openConflict();

      expect(screen.getByRole('group', { name: '값1' }).textContent).toMatch(
        /지금 값재고 연결: 재고.*내가 고른 값재고 연결: 연결 안 됨.*품절로 표시/
      );
      expect(skuOf(first.id)).toEqual(['재고']);
      expect(readStored(second.id).stockPolicy.availabilityOverride).toBe(
        'manual_out_of_stock'
      );
      expect(screen.queryByText(/새로고침/)).toBeNull();
      expect(guarded()).toBe(true);

      await openApply();

      expect(
        within(await screen.findByRole('alertdialog')).getByText(
          /재고 연결이 바뀐 옵션이 있어요/
        )
      ).toBeTruthy();
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it.each([
      [/지금 값/, ['재고'], null],
      [/내가 고른 값/, [], 'manual_out_of_stock'],
    ])(
      '%s 을 고르면 묻기를 끝내고 그 옵션 전체를 그 값으로 둔다',
      async (name, links, override) => {
        const { first } = await openConflict();

        await pick(name);

        expect(screen.queryByRole('group', { name: '값1' })).toBeNull();
        await waitFor(
          () => {
            expect(skuOf(first.id)).toEqual(links);
            expect(readStored(first.id).stockPolicy.availabilityOverride).toBe(
              override
            );
          },
          { timeout: 2000 }
        );
      }
    );

    describe('고른 값이 앞선 저장을 기다리는 동안', () => {
      const LOCKED =
        '고른 값을 저장하는 중이라서 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.';
      const isLocked = (element: HTMLElement) =>
        element.closest('[inert]') !== null;
      const readPrices = () =>
        ['값1 판매가', '값2 판매가'].map((label) =>
          screen.getByLabelText(label).getAttribute('value')
        );

      async function waitWhileSaving() {
        await openConflict();
        let finish: () => void = () => undefined;
        mockReplaceRules.mockClear();
        mockReplaceRules.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () =>
                resolve({ basePriceRules: [], membershipPriceRules: [] });
            })
        );
        fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
        fireEvent.change(screen.getByLabelText('판매가'), {
          target: { value: '2000' },
        });
        fireEvent.click(screen.getByText(/개에 넣기/));
        await waitFor(() => expect(mockReplaceRules).toHaveBeenCalled(), {
          timeout: 2000,
        });
        await pick(/내가 고른 값/);

        return () => act(async () => finish());
      }

      it('옵션 종류와 값, 여러 줄 넣기, 사진, 디지털 전환까지 모두 잠그고, 끝나면 푼다', async () => {
        const finish = await waitWhileSaving();
        const section = () => [
          screen.getByLabelText('값2 지우기'),
          screen.getByLabelText('값2 판매가'),
          screen.getByText('가격·판매 방식 넣기'),
          screen.getByText('사진 여러 장 올리기'),
          screen.getByLabelText('디지털 상품처럼 재고를 세지 않아요'),
        ];

        expect(section().map(isLocked)).toEqual(section().map(() => true));
        expect(isLocked(screen.getByLabelText(/^상품명/))).toBe(false);

        await finish();

        await waitFor(() =>
          expect(section().map(isLocked)).toEqual(section().map(() => false))
        );
      });

      it('되돌리기는 아무 옵션도 바꾸지 않고 까닭을 알려 준다', async () => {
        await waitWhileSaving();
        const filled = readPrices();
        undoToast();

        expect(readPrices()).toEqual(filled);
        expect(jest.mocked(toast.error).mock.lastCall?.[0]).toBe(LOCKED);
      });

      it('옵션 값을 지우려 해도 지우지 않고 지웠다고 하지 않는다', async () => {
        await waitWhileSaving();
        jest.mocked(toast).mockClear();
        fireEvent.click(screen.getByLabelText('값2 지우기'));

        expect(screen.getByLabelText('값2 판매가')).toBeTruthy();
        expect(toast).not.toHaveBeenCalled();
        expect(jest.mocked(toast.error).mock.lastCall?.[0]).toBe(LOCKED);
      });
    });
  });

  it('드래프트를 다른 곳에서 먼저 반영했으면 저장을 멈추고 최신 내용을 열게 한다', async () => {
    mountNewOptions();
    mockSaveMatchings.mockRejectedValue(
      Object.assign(new Error('conflict'), {
        response: { status: 409, data: { code: 'VARIANT_ALREADY_LIVE' } },
      })
    );
    editSaleMode();

    expect(
      await screen.findByText(
        '다른 곳에서 먼저 반영했어요.',
        {},
        { timeout: 2000 }
      )
    ).toBeTruthy();
    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
    expect(screen.getByText('품절로 표시')).toBeTruthy();
    expect(screen.queryByText('다시 시도')).toBeNull();
    expect(screen.queryByRole('button', { name: '쇼핑몰에 반영' })).toBeNull();
    expect(guarded()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '최신 내용 보기' }));
    expect(reopen).toHaveBeenCalledWith(null);
  });

  it('다른 탭에서 넣은 옵션이 보이면 저장을 멈추고 다시 열게 한다', async () => {
    const [group] = draftVersion.optionGroups;
    mockUpdateVersion.mockResolvedValue({
      ...draftVersion,
      optionGroups: [
        {
          ...group,
          values: [
            ...group.values,
            { ...group.values[0], id: 'v-3', displayName: '값3', sortOrder: 3 },
          ],
        },
      ],
    });
    mount({ version: draftVersion });
    fireEvent.change(screen.getByLabelText(/^상품명/), {
      target: { value: '새 이름' },
    });

    expect(
      await screen.findByText(
        '다른 곳에서 옵션이 바뀌었어요.',
        {},
        { timeout: 2000 }
      )
    ).toBeTruthy();
    expect(screen.getByLabelText(/^상품명/)).toHaveProperty('value', '새 이름');
    expect(screen.queryByText('다시 시도')).toBeNull();
    expect(screen.queryByRole('button', { name: '쇼핑몰에 반영' })).toBeNull();
    expect(mockUpdateVersion).toHaveBeenCalledTimes(1);
    expect(guarded()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
    expect(reopen).toHaveBeenCalledWith('ver-draft');
  });

  it('저장하는 중에 나가려 하면 나머지가 남는다고 하지 않는다', async () => {
    mockReplaceRules.mockReturnValue(new Promise(() => undefined));
    mount();
    editSaleMode();
    editPrice();
    act(() => guardedNavigate(() => undefined));

    expect(
      await screen.findByText(/아직 저장하지 못한 내용이 사라져요/)
    ).toBeTruthy();
    expect(screen.queryByText(/나머지는 드래프트에 남아요/)).toBeNull();
  });

  it('쓰던 드래프트가 있으면 알려 주고 이어 쓰는 곳으로 보낸다', () => {
    mount({ drafts: [node('ver-old', 'draft')] });

    expect(
      screen.getByRole('link', { name: /이어 쓰기/ }).getAttribute('href')
    ).toBe('/mall/products-list/m-1?versionId=ver-old');
  });

  it('드래프트를 쓰는 동안 다른 버전이 판매됐으면 열 때 알려 준다', () => {
    const { unmount } = mount({ version: draftVersion });
    expect(screen.queryByText(/쇼핑몰 내용이 바뀌었어요/)).toBeNull();
    unmount();

    mount({ version: { ...draftVersion, parentVersionId: 'ver-before' } });
    expect(screen.getByText(/쇼핑몰 내용이 바뀌었어요/)).toBeTruthy();
  });

  it('바꾼 내용을 취소하면 드래프트를 지우고 판매 중 버전을 다시 연다', async () => {
    mockDeleteDraft.mockResolvedValue({});
    addDraft();
    mount({ version: draftVersion });
    fireEvent.click(screen.getByRole('button', { name: '바꾼 내용 취소' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '모두 취소하기' }));
    });

    expect(mockDeleteDraft).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-draft',
    });
    expect(reopen).toHaveBeenCalledWith(null);
  });

  it('미뤄 둔 판매 방식이 있으면 나갈 때 무엇이 사라지는지 묻는다', async () => {
    mount();
    editSaleMode();
    expect(
      await screen.findByText(
        /재고 연결과 판매 방식은 쇼핑몰에 반영할 때 저장돼요/,
        {},
        { timeout: 2000 }
      )
    ).toBeTruthy();
    expect(screen.queryByText(/방금 저장했어요/)).toBeNull();
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(guarded()).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '나중에 이어 쓰기' }));
    });

    expect(
      screen.getByText(
        '지금 나가면 바꾼 재고 연결과 판매 방식이 사라져요. 나머지는 드래프트에 남아요.'
      )
    ).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('쇼핑몰에 반영', () => {
  it('바뀐 내용을 보여 주고, 두 번 눌러도 재고 연결과 판매 방식을 실어 한 번만 반영한다', async () => {
    const order: string[] = [];
    const policy: StockPolicyDto = {
      preStockSellable: false,
      alwaysSellableZeroStock: false,
      availabilityOverride: null,
      comingSoonDate: null,
      restockDate: null,
      restockApproximate: false,
      discontinuing: false,
    };
    mockPublish.mockImplementation(async (request) => {
      order.push('publish');
      corePublish(request);
    });
    mount();
    editPrice();
    editSaleMode();
    await openApply();

    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('2가지를 쇼핑몰에 반영할까요?')
    ).toBeTruthy();
    expect(within(dialog).getByText('값1 판매가')).toBeTruthy();
    expect(within(dialog).getByText('값1 판매 방식')).toBeTruthy();

    await confirm(2);

    expect(order).toEqual(['publish']);
    expect(mockPublish).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-draft',
      expectedActiveVersionId: 'ver-live',
      expectedOwnerId: 'me',
      heldStock: [
        {
          variantId: 'var-1',
          policy: { ...policy, availabilityOverride: 'manual_out_of_stock' },
          expected: { links: [{ skuId: 'sku-var-1', quantity: 2 }], policy },
        },
      ],
    });
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(reopen).toHaveBeenCalledWith(null);
  });

  it('확인하는 동안 다른 직원이 이어받았으면 반영하지 않고 창을 닫아 알려 준다', async () => {
    mount();
    editPrice();
    await openApply();
    await screen.findByText('1가지를 쇼핑몰에 반영할까요?');
    mockPublish.mockRejectedValue(
      refuse('DRAFT_OWNER_CHANGED', '그사이 다른 직원이 이어받았습니다.')
    );
    await confirm();

    expect(
      await screen.findByText('다른 직원이 이어서 작성하고 있어요.')
    ).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(reopen).not.toHaveBeenCalled();
  });

  describe('편집하는 동안 판매 중인 상품에서 같은 칸이 바뀌었으면', () => {
    function changeLive(overrides: Partial<LoadedVersion['version']>) {
      versions.getById.mockImplementation(async (_masterId, id) =>
        id === 'ver-live'
          ? { ...active.version, ...overrides }
          : { ...draftVersion, name: '내 이름' }
      );
    }

    function mountMine() {
      addDraft();
      mount({ version: { ...draftVersion, name: '내 이름' } });
    }

    it('지금 값과 견주고, 반영하기 전에 어느 칸인지 알려 준다', async () => {
      changeLive({ name: '남의 이름', isVisibleToMembersOnly: true });
      mountMine();
      await openApply();

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByText('2가지를 쇼핑몰에 반영할까요?')
      ).toBeTruthy();
      expect(within(dialog).getByText('남의 이름')).toBeTruthy();
      expect(
        within(dialog).getByText(
          '편집하는 동안 쇼핑몰에서 바뀐 내용이 있어요. 반영하면 이 화면의 값으로 바뀌어요: 상품명, 멤버십 회원만 보기'
        )
      ).toBeTruthy();
    });

    it('바뀐 것이 없으면 알리지 않는다', async () => {
      changeLive({});
      mountMine();
      await openApply();
      await screen.findByText('1가지를 쇼핑몰에 반영할까요?');

      expect(screen.queryByText(/편집하는 동안 쇼핑몰에서/)).toBeNull();
    });
  });

  describe('편집하는 동안 판매 중인 옵션의 연결이 새로 바뀌었으면', () => {
    const [first, ...others] = draftVersion.variants;
    const cloned = {
      ...draftVersion,
      name: '내 이름',
      variants: [{ ...first, id: 'clone-1' }, ...others],
    };
    const linkAs = (variantId: string, skuId: string, quantity = 2) =>
      store({ variantId, links: [{ skuId, quantity }], policy: {} });

    function mountClone() {
      addDraft();
      versions.getById.mockImplementation(async (_masterId, id) =>
        id === 'ver-live' ? active.version : cloned
      );
      const draft = {
        version: cloned,
        rules: loadedFixture({ version: cloned }).rules,
        matchings: cloned.variants.map(({ id }) => readStored(id)),
      };
      mount({ ...draft, matchings: inheritMatchings(draft, active) });
      linkAs('var-1', 'sku-newer', 7);
    }

    it('따로 저장해 둔 연결이 있는 복제 옵션은 지금 연결을 바꾼다고 반영하기 전에 알린다', async () => {
      linkAs('clone-1', 'sku-var-1');
      mountClone();
      await openApply();

      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('값1 재고 연결')).toBeTruthy();
      expect(dialog.textContent).toContain('1개 팔리면 7개');
    });

    it('따로 저장한 것이 없는 복제 옵션은 지금 연결을 물려받으므로 바뀐다고 하지 않는다', async () => {
      mountClone();
      await openApply();

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByText('1가지를 쇼핑몰에 반영할까요?')
      ).toBeTruthy();
      expect(within(dialog).queryByText('값1 재고 연결')).toBeNull();
    });

    it('고친 옵션은 지금 연결과 견준다', async () => {
      mountClone();
      fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
      fireEvent.change(screen.getByLabelText('1개 팔리면 빠지는 재고'), {
        target: { value: '5' },
      });
      await openApply();

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('1개 팔리면 7개');
      expect(dialog.textContent).toContain('1개 팔리면 5개');
    });

    it('다른 직원도 같은 수량으로 바꾼 것을 확인 창에서 읽은 뒤 처음 값으로 되돌리면, 바뀐 내용으로 보여 주고 넣는다', async () => {
      const editQuantity = (value: string) => {
        const input = screen.getByLabelText('1개 팔리면 빠지는 재고');
        fireEvent.change(input, { target: { value } });
        fireEvent.blur(input);
      };
      addDraft();
      mount({ version: draftVersion });
      fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
      editQuantity('5');
      linkAs('var-1', 'sku-var-1', 5);
      await openApply();
      expect(await screen.findByText('바뀐 내용이 없어요')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '닫기' }));

      editQuantity('2');
      await openApply();

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByText('1가지를 쇼핑몰에 반영할까요?')
      ).toBeTruthy();
      expect(dialog.textContent).toContain('1개 팔리면 5개');
      expect(dialog.textContent).toContain('1개 팔리면 2개');

      await confirm();

      expect(mockPublish.mock.calls[0][0].heldStock).toMatchObject([
        {
          variantId: 'var-1',
          links: [{ skuId: 'sku-var-1', quantity: 2 }],
          expected: { links: [{ skuId: 'sku-var-1', quantity: 5 }] },
        },
      ]);
    });

    it('지금 연결을 읽지 못하면 반영하지 않는다', async () => {
      mountClone();
      readMatchings.mockRejectedValue(new Error('timeout'));
      await openApply();

      expect(
        await screen.findByText('바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.')
      ).toBeTruthy();
    });
  });

  it('꼭 채울 곳이 비면 반영하지 않는다', async () => {
    mount();
    editPrice('');
    await openApply();

    expect(await screen.findByText('아직 채울 곳이 있어요')).toBeTruthy();
    expect(
      screen.getByText('아래를 채우면 쇼핑몰에 반영할 수 있어요.')
    ).toBeTruthy();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('다른 사람이 먼저 반영했으면 덮어쓰지 않고 고친 내용을 남긴다', async () => {
    mount();
    editPrice();
    await openApply();
    await screen.findByText('1가지를 쇼핑몰에 반영할까요?');
    sell('ver-other');
    await confirm();

    expect(await screen.findByText('다른 사람이 먼저 반영했어요')).toBeTruthy();
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockSaveMatchings).not.toHaveBeenCalled();
    expect(screen.getByLabelText('값1 판매가')).toHaveProperty(
      'value',
      '1,500'
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '최신 내용 보기' }));
    });
    expect(reopen).toHaveBeenCalledWith(null);
  });

  describe('응답이 끊기면', () => {
    async function loseAnswer(commit: boolean) {
      mount();
      editSaleMode();
      await openApply();
      await screen.findByText('1가지를 쇼핑몰에 반영할까요?');
      mockPublish.mockImplementationOnce(async (request) => {
        if (commit) {
          corePublish(request);
        }

        throw new Error('timeout');
      });
      await confirm();

      return within(await screen.findByRole('alertdialog'));
    }

    it.each([true, false])(
      '반영됐든 아니든(%s) 스스로 됐다거나 안 됐다고 하지 않고, 아직 모른다며 다시 확인하게 한다',
      async (commit) => {
        const dialog = await loseAnswer(commit);

        expect(
          dialog.getByText(
            '쇼핑몰에 반영됐는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.'
          )
        ).toBeTruthy();
        expect(dialog.getByRole('button', { name: '다시 확인' })).toBeTruthy();
        expect(dialog.queryByRole('button', { name: '반영하기' })).toBeNull();
        expect(mockPublish).toHaveBeenCalledTimes(1);
        expect(versions.listByMaster).not.toHaveBeenCalled();
        expect(reopen).not.toHaveBeenCalled();
        expect(guarded()).toBe(true);
      }
    );

    it.each([true, false])(
      '다시 확인은 같은 요청을 한 번 더 보내고, 서버의 답대로 마친다(%s)',
      async (commit) => {
        await loseAnswer(commit);
        await confirm(1, '다시 확인');

        expect(mockPublish).toHaveBeenCalledTimes(2);
        expect(mockPublish.mock.calls[1][0]).toEqual(
          mockPublish.mock.calls[0][0]
        );
        expect(readStored('var-1').stockPolicy.availabilityOverride).toBe(
          'manual_out_of_stock'
        );
        expect(reopen).toHaveBeenCalledWith(null);
      }
    );

    it('다시 확인해도 답이 없으면 계속 모른다고 한다', async () => {
      const dialog = await loseAnswer(true);
      mockPublish.mockRejectedValueOnce(new Error('timeout'));
      await confirm(1, '다시 확인');

      expect(dialog.getByRole('button', { name: '다시 확인' })).toBeTruthy();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('그사이 다른 사람이 같은 드래프트를 반영해 내 판매 방식이 빠졌으면, 마쳤다고 하지 않고 고친 값을 화면에 남긴다', async () => {
      const dialog = await loseAnswer(false);
      sell('ver-draft');
      await confirm(1, '다시 확인');

      expect(dialog.getByText('적용되지 않은 값이 있어요')).toBeTruthy();
      expect(
        dialog.getByRole('list', { name: '적용하지 못한 값' }).textContent
      ).toMatch(/값1/);
      expect(toast.success).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();

      fireEvent.click(dialog.getByRole('button', { name: '닫기' }));

      expect(reopen).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
      expect(screen.getByLabelText('값1 판매 방식')).toHaveProperty(
        'value',
        'soldOut'
      );
      expect(guarded()).toBe(true);
      expect(
        screen.getByText('쇼핑몰에 들어가지 않은 값이 있어요.')
      ).toBeTruthy();

      fireEvent.click(
        screen.getByRole('button', { name: '적용되지 않은 값 보기' })
      );
      fireEvent.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: '최신 내용 보기',
        })
      );

      expect(reopen).toHaveBeenCalledWith(null);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it.each([400, 401, 403, 404, 409, 429, 500])(
      '다시 확인한 답이 반영에 대한 것이 아니면(%s) 계속 모른다고 하고 같은 요청으로 다시 확인하게 한다',
      async (status) => {
        const dialog = await loseAnswer(true);
        mockPublish.mockRejectedValueOnce(
          Object.assign(new Error('refused'), {
            response: { status, data: { message: '지금은 할 수 없습니다' } },
          })
        );
        await confirm(1, '다시 확인');

        expect(
          dialog.getByText(
            '쇼핑몰에 반영됐는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.'
          )
        ).toBeTruthy();
        expect(screen.getByLabelText('값1 판매 방식')).toHaveProperty(
          'value',
          'soldOut'
        );
        expect(guarded()).toBe(true);

        await confirm(1, '다시 확인');

        expect(mockPublish.mock.calls[2][0]).toEqual(
          mockPublish.mock.calls[0][0]
        );
        expect(reopen).toHaveBeenCalledWith(null);
      }
    );

    it.each([
      [
        '반영된 뒤 다른 버전으로 바뀌었어요',
        () => {
          sell('ver-live');
        },
      ],
      [
        '반영하려던 내용이 삭제됐어요',
        () => {
          tree = tree.filter((version) => version.id !== 'ver-draft');
        },
      ],
    ])(
      '%s: 다시 반영하지 않고 고친 값을 둔 채 최신 내용을 열게 한다',
      async (title, change) => {
        const dialog = await loseAnswer(true);
        change();
        await confirm(1, '다시 확인');

        expect(dialog.getByText(title)).toBeTruthy();
        expect(dialog.queryByRole('button', { name: '다시 확인' })).toBeNull();
        expect(tree.find((version) => version.status === 'active')?.id).toBe(
          title.startsWith('반영된') ? 'ver-live' : undefined
        );
        expect(screen.getByLabelText('값1 판매 방식')).toHaveProperty(
          'value',
          'soldOut'
        );
        expect(guarded()).toBe(true);
        expect(toast.success).not.toHaveBeenCalled();

        fireEvent.click(dialog.getByRole('button', { name: '최신 내용 보기' }));

        expect(reopen).toHaveBeenCalledWith(null);
      }
    );

    it('그사이 다른 버전이 반영됐으면 다시 확인할 때 먼저 반영했다고 알려 준다', async () => {
      await loseAnswer(false);
      sell('ver-other');
      await confirm(1, '다시 확인');

      expect(
        await screen.findByText('다른 사람이 먼저 반영했어요')
      ).toBeTruthy();
    });
  });

  it('다른 사람이 같은 드래프트를 먼저 반영했으면 내 요청을 성공으로 보지 않고 빠진 값을 알려 준다', async () => {
    mount();
    editSaleMode();
    await openApply();
    await screen.findByText('1가지를 쇼핑몰에 반영할까요?');
    sell('ver-draft');
    await confirm();

    expect(await screen.findByText('적용되지 않은 값이 있어요')).toBeTruthy();
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(reopen).not.toHaveBeenCalled();
    expect(readStored('var-1').stockPolicy.availabilityOverride).toBeNull();
    expect(guarded()).toBe(true);
  });

  it('거절되면 서버가 알려 준 이유를 보여 준다', async () => {
    mount();
    editSaleMode();
    await openApply();
    mockPublish.mockRejectedValueOnce(
      Object.assign(new Error('refused'), {
        response: {
          status: 400,
          data: { message: '판매가가 0원 이하인 옵션이 1개 있습니다' },
        },
      })
    );
    await confirm();

    expect(
      await screen.findByText('판매가가 0원 이하인 옵션이 1개 있습니다')
    ).toBeTruthy();
    expect(reopen).not.toHaveBeenCalled();
    expect(versions.listByMaster).not.toHaveBeenCalled();
  });

  it('읽은 뒤 그 사이 바뀐 옵션이 있다고 서버가 거절하면 반영하지 않고 옵션 이름을 알려 준다', async () => {
    mount();
    editSaleMode();
    await openApply();
    mockPublish.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          code: 'HELD_STOCK_CHANGED',
          message: '그사이 재고 연결이나 판매 방식이 바뀐 옵션이 1개 있어요',
          errors: [{ variantId: 'var-1' }],
        },
      },
    });
    await confirm();

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(
      /그 사이 재고 연결이나 판매 방식이 바뀐 옵션이 있어서 반영하지 않았어요/
    );
    expect(within(dialog).getByRole('alert').textContent).toMatch(/값1/);
    expect(reopen).not.toHaveBeenCalled();
    expect(mockSaveMatchings).not.toHaveBeenCalled();

    await confirm();
    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(reopen).toHaveBeenCalledWith(null);
  });

  it('보내는 사이 바뀌어 서버가 거절하면 고친 값을 두고 바로 두 값을 보여 준다', async () => {
    mount();
    editSaleMode();
    await openApply();
    mockPublish.mockImplementationOnce(async (request) => {
      store(
        {
          variantId: 'var-1',
          links: [{ skuId: 'sku-var-1', quantity: 2 }],
          policy: {
            availabilityOverride: 'coming_soon',
            comingSoonDate: '2027-01-01',
          },
        },
        true
      );

      return corePublish(request);
    });
    await confirm();

    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('radio', { name: /지금 값.*출시 예정/ })
    ).toHaveProperty('checked', false);
    expect(
      within(dialog).getByRole('radio', { name: /내가 고른 값.*품절로 표시/ })
    ).toHaveProperty('checked', false);
    expect(screen.getByLabelText('값1 판매 방식')).toHaveProperty(
      'value',
      'soldOut'
    );

    await pick(/내가 고른 값/);
    await confirm();

    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(readStored('var-1').stockPolicy.availabilityOverride).toBe(
      'manual_out_of_stock'
    );
    expect(reopen).toHaveBeenCalledWith(null);
  });

  it('재고 연결을 읽지 못하면 반영하지 않는다', async () => {
    mount();
    editSaleMode();
    await openApply();
    await screen.findByRole('button', { name: '반영하기' });
    jest
      .mocked(matchingClient.getVariantMatchingBatch)
      .mockRejectedValueOnce(new Error('offline'));
    await confirm();

    expect(
      await screen.findByText('바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.')
    ).toBeTruthy();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it.each([
    ['내 값', /내가 고른 값/, '5', { skuId: 'sku-var-1', quantity: 5 }, 1],
    ['지금 값', /지금 값/, '1', { skuId: 'sku-newer', quantity: 1 }, 0],
  ])(
    '그 사이 연결이 바뀌었으면 고친 값을 둔 채 두 값을 보여 주고, %s 을 고르면 그 값이 남는다',
    async (_name, choice, quantity, link, published) => {
      mount();
      fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
      fireEvent.change(screen.getByLabelText('1개 팔리면 빠지는 재고'), {
        target: { value: '5' },
      });
      await openApply();
      const button = await screen.findByRole('button', { name: '반영하기' });
      store({
        variantId: 'var-1',
        links: [{ skuId: 'sku-newer', quantity: 1 }],
        policy: {},
      });
      await act(async () => {
        fireEvent.click(button);
      });

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toMatch(
        /그 사이 다른 곳에서 바뀐 값이 있어서 반영하지 않았어요/
      );
      expect(dialog.textContent).toMatch(/값1/);
      expect(dialog.textContent).toMatch(/내가 고른 값.*1개 팔리면 5개/);
      expect(mockSaveMatchings).not.toHaveBeenCalled();
      expect(mockPublish).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
      fireEvent.blur(screen.getByLabelText('1개 팔리면 빠지는 재고'));

      expect(screen.getByLabelText('1개 팔리면 빠지는 재고')).toHaveProperty(
        'value',
        '5'
      );
      expect(guarded()).toBe(true);

      await openApply();
      await confirm();
      await pick(choice);

      expect(screen.getByLabelText('1개 팔리면 빠지는 재고')).toHaveProperty(
        'value',
        quantity
      );

      if (published) {
        await confirm();
      }

      expect(readStored('var-1').matching?.links).toMatchObject([link]);
      expect(mockPublish).toHaveBeenCalledTimes(published);
    }
  );

  describe('저장된 값마다 그 사이 바뀐 것을 알린다', () => {
    const PLAIN: StockPolicyDto = {
      preStockSellable: false,
      alwaysSellableZeroStock: false,
      availabilityOverride: null,
      comingSoonDate: null,
      restockDate: null,
      restockApproximate: false,
      discontinuing: false,
    };
    const SOON: Partial<StockPolicyDto> = {
      availabilityOverride: 'coming_soon',
      comingSoonDate: '2027-01-10',
    };
    const LINKS = [{ skuId: 'sku-var-1', quantity: 2 }];
    const setDate = (date: string) =>
      fireEvent.change(screen.getByLabelText(/^(출시일|재입고 예정일)$/), {
        target: { value: date },
      });
    const setMode = (value: string) =>
      fireEvent.change(screen.getByLabelText('값1 판매 방식'), {
        target: { value },
      });
    const setQuantity = (value: string) =>
      fireEvent.change(screen.getByLabelText('1개 팔리면 빠지는 재고'), {
        target: { value },
      });

    function change(policy: Partial<StockPolicyDto>, links = LINKS) {
      store({ variantId: 'var-1', links, policy });
      store({ variantId: 'var-1', links, policy }, true);
    }

    function open(policy: Partial<StockPolicyDto>) {
      change({ ...PLAIN, ...policy });
      const matchings = active.matchings?.map((item) =>
        readStored(item.variantId)
      );
      mount({ matchings, live: { ...active, matchings: matchings ?? null } });
      fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
    }

    async function tryToApply() {
      const button = await screen.findByRole('button', { name: '반영하기' });
      await act(async () => {
        fireEvent.click(button);
      });
    }

    type OptionCase = {
      field: string;
      base?: Partial<StockPolicyDto>;
      edit: () => void;
      theirs: Partial<StockPolicyDto>;
      links?: typeof LINKS;
      mine: string;
      current: string;
      saved: Partial<StockPolicyDto>;
    };

    const FIELDS: OptionCase[] = [
      {
        field: 'restockDate',
        edit: () => setDate('2027-02-01'),
        theirs: { ...SOON, restockDate: '2027-03-01' },
        mine: '판매 방식: 재고만큼만 판매출시일: 없음재입고 예정일: 2027-02-01',
        current:
          '판매 방식: 출시 예정출시일: 2027-01-10재입고 예정일: 2027-03-01',
        saved: { restockDate: '2027-02-01' },
      },
      {
        field: 'restockApproximate',
        base: { restockDate: '2027-01-01' },
        edit: () => setDate('2027-02-01'),
        theirs: { restockApproximate: true },
        mine: '재입고 예정일: 2027-02-01',
        current: '재입고 예정일: 2027-01-01 (대략적인 일정)',
        saved: { restockDate: '2027-02-01' },
      },
      {
        field: 'alwaysSellableZeroStock',
        edit: () => setMode('backorder'),
        theirs: { preStockSellable: true, alwaysSellableZeroStock: true },
        mine: '항상 판매: 끔',
        current: '항상 판매: 켬',
        saved: { preStockSellable: true },
      },
      {
        field: 'preStockSellable',
        edit: () => setMode('backorder'),
        theirs: { preStockSellable: false, alwaysSellableZeroStock: true },
        mine: '선판매: 켬항상 판매: 끔',
        current: '선판매: 끔항상 판매: 켬',
        saved: { preStockSellable: true },
      },
      {
        field: 'availabilityOverride',
        edit: () => setMode('soldOut'),
        theirs: SOON,
        mine: '판매 방식: 품절로 표시출시일: 없음',
        current: '판매 방식: 출시 예정출시일: 2027-01-10',
        saved: { availabilityOverride: 'manual_out_of_stock' },
      },
      {
        field: 'comingSoonDate',
        base: SOON,
        edit: () => setDate('2027-02-01'),
        theirs: { ...SOON, comingSoonDate: '2027-03-01' },
        mine: '출시일: 2027-02-01',
        current: '출시일: 2027-03-01',
        saved: { ...SOON, comingSoonDate: '2027-02-01' },
      },
      {
        field: 'quantity',
        edit: () => setQuantity('5'),
        theirs: {},
        links: [{ skuId: 'sku-var-1', quantity: 3 }],
        mine: '재고 연결: 재고 (1개 팔리면 5개)',
        current: '재고 연결: 재고 (1개 팔리면 3개)',
        saved: {},
      },
    ];

    async function conflict({ base = {}, edit, theirs, links }: OptionCase) {
      open(base);
      edit();
      fireEvent.click(screen.getByLabelText('단종 예정 표시'));
      await openApply();
      await screen.findByRole('button', { name: '반영하기' });
      change(theirs, links);
      await tryToApply();
    }

    it.each(FIELDS)(
      '$field: 다른 값을 모두 두 쪽으로 보여 주고, 내 값을 고르면 옵션 전체를 내 값으로 넣는다',
      async (item) => {
        await conflict(item);

        const list = screen.getByRole('list', { name: '적용하지 못한 값' });
        expect(within(list).getAllByRole('listitem')).toHaveLength(1);
        expect(list.textContent).toBe(
          `값1지금 값${item.current}단종 예정 표시: 끔내가 고른 값${item.mine}단종 예정 표시: 켬`
        );
        expect(mockPublish).not.toHaveBeenCalled();

        await pick(/내가 고른 값/);
        await confirm();

        expect(readStored('var-1').stockPolicy).toEqual({
          ...PLAIN,
          ...item.saved,
          discontinuing: true,
        });
        expect(reopen).toHaveBeenCalledWith(null);
      }
    );

    it.each(FIELDS)(
      '$field: 지금 값을 고르면 그 옵션은 바뀐 것이 없고 아무것도 넣지 않는다',
      async (item) => {
        await conflict(item);
        const theirs = readStored('var-1');

        await pick(/지금 값/);

        expect(await screen.findByText('바뀐 내용이 없어요')).toBeTruthy();
        expect(readStored('var-1')).toEqual(theirs);
        expect(mockPublish).not.toHaveBeenCalled();
        expect(guarded()).toBe(false);
      }
    );

    it.each([
      ['내 값', /내가 고른 값/, '더 고치기', '2027-02-01'],
      ['지금 값', /지금 값/, '닫기', '2027-03-01'],
    ])(
      '%s 을 고른 뒤 판매 방식을 바꿔도 고른 재입고 예정일이 나온다',
      async (_name, choice, close, date) => {
        await conflict(FIELDS[0]);
        await pick(choice);
        fireEvent.click(await screen.findByRole('button', { name: close }));
        setMode('stock');

        expect(screen.getByLabelText('재입고 예정일')).toHaveProperty(
          'value',
          date
        );
      }
    );

    it('지금 값을 고른 뒤 처음 값으로 되돌리면 지금 값과 견줘 바뀐 내용으로 알리고 넣는다', async () => {
      open({});
      setQuantity('5');
      await openApply();
      await screen.findByRole('button', { name: '반영하기' });
      change({}, [{ skuId: 'sku-var-1', quantity: 7 }]);
      await tryToApply();
      await pick(/지금 값/);
      expect(await screen.findByText('바뀐 내용이 없어요')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '닫기' }));

      setQuantity('2');
      await openApply();

      const changes = await screen.findByRole('list', { name: '바뀐 내용' });
      expect(changes.textContent).toBe(
        '값1 재고 연결재고 (1개 팔리면 2개)이전 값 재고 (1개 팔리면 7개)'
      );
      await confirm();
      expect(readStored('var-1').matching?.links).toMatchObject([
        { skuId: 'sku-var-1', quantity: 2 },
      ]);
    });
  });

  it('한 옵션의 연결과 판매 방식을 모두 적용하지 못하면 한 번에 알려 준다', async () => {
    mount();
    editSaleMode();
    fireEvent.click(screen.getByRole('button', { name: '값1 더보기' }));
    fireEvent.change(screen.getByLabelText('1개 팔리면 빠지는 재고'), {
      target: { value: '5' },
    });
    await openApply();
    const button = await screen.findByRole('button', { name: '반영하기' });
    store({
      variantId: 'var-1',
      links: [{ skuId: 'sku-newer', quantity: 1 }],
      policy: {
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-01-01',
      },
    });
    await act(async () => {
      fireEvent.click(button);
    });

    const list = await screen.findByRole('list', {
      name: '적용하지 못한 값',
    });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(
        /^값1지금 값재고 연결: .*판매 방식: 출시 예정출시일: 2027-01-01내가 고른 값재고 연결: .*1개 팔리면 5개.*판매 방식: 품절로 표시출시일: 없음$/
      ),
    ]);
  });

  it.each([true, false])(
    '멤버십 전용 구매만 되돌아가면(%s) 반영할 것이 없다고 한다',
    async (isOnlyChange) => {
      versions.getById.mockImplementation(async (_masterId, id) => ({
        ...draftVersion,
        purchaseConstraint: {
          requiresMembership: id === 'ver-live',
          lifetimeQuantityLimit: null,
        },
      }));
      mount({
        version: isOnlyChange ? draftVersion : { ...draftVersion, brand: '새' },
      });
      await openApply();

      if (isOnlyChange) {
        expect(await screen.findByText('바뀐 내용이 없어요')).toBeTruthy();
        expect(screen.queryByText('멤버십 전용 구매')).toBeNull();
      } else {
        expect(await screen.findByText('멤버십 전용 구매')).toBeTruthy();
      }
    }
  );

  it('반영하는 동안 나가려 하면 묻고, 나간 뒤에는 다른 화면의 주소를 바꾸지 않는다', async () => {
    let finish: () => void = () => undefined;
    const { unmount } = mount({ version: draftVersion });
    mockPublish.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    editPrice();
    await openApply();
    await confirm();
    expect(mockPublish).toHaveBeenCalled();
    expect(guarded()).toBe(true);
    unmount();

    await act(async () => finish());

    expect(reopen).not.toHaveBeenCalled();
  });

  it('가격 규칙에 판매가가 없는 옵션을 판매 안 함으로 바꾸면 바로 반영할 수 있다', async () => {
    const [rule] = active.rules?.basePriceRules ?? [];
    const rules = {
      basePriceRules: [
        {
          ...rule,
          scopeType: 'with_option' as const,
          scopeTargetIds: ['v-1'],
          operationValue: 3000,
        },
      ],
      membershipPriceRules: [],
    };
    pricing.getRules.mockResolvedValue(rules);
    mount({ version: draftVersion, rules, live: { ...active, rules } });
    await openApply();
    expect(await screen.findByText('아직 채울 곳이 있어요')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));

    fireEvent.click(screen.getByRole('button', { name: '값2 더보기' }));
    fireEvent.click(screen.getByRole('button', { name: '이 옵션 판매 안 함' }));
    await openApply();

    expect(await screen.findByText('값2 판매 여부')).toBeTruthy();
    expect(screen.getByRole('button', { name: '반영하기' })).toBeTruthy();
    expect(screen.queryByText('가격 규칙')).toBeNull();
  });

  describe('쇼핑몰에 보이는 값을 읽지 못하면 반영하지 않고 이유를 알린다', () => {
    const PRICE = '가격';
    const STOCK = '재고 연결과 판매 방식';
    const EXTRAS = '추가 상품, 수량 할인, 멤버십 전용 구매';
    const forLive = (error: Error) => async (_masterId: string, id: string) => {
      if (id === 'ver-live') {
        throw error;
      }

      return [];
    };
    const READS: [string, (error: Error) => void][] = [
      [
        PRICE,
        (error) =>
          pricing.getRules.mockImplementation(async (id) => {
            if (id === 'ver-live') {
              throw error;
            }

            return { basePriceRules: [], membershipPriceRules: [] };
          }),
      ],
      [STOCK, (error) => readMatchings.mockRejectedValue(error)],
      [
        EXTRAS,
        (error) => versions.getAddons.mockImplementation(forLive(error)),
      ],
    ];

    async function expectStopped(title: string, detail: string) {
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('아직 반영하지 않았어요')).toBeTruthy();
      expect(within(dialog).getByText(title)).toBeTruthy();
      expect(within(dialog).getByText(detail)).toBeTruthy();
      expect(
        within(dialog).queryByRole('button', { name: '반영하기' })
      ).toBeNull();
      expect(mockPublish).not.toHaveBeenCalled();
    }

    it.each(READS)('볼 권한이 없어진 %s', async (name, fail) => {
      mount({ version: { ...draftVersion, name: '새 이름' } });
      fail(
        Object.assign(new Error('forbidden'), { response: { status: 403 } })
      );
      await openApply();

      await expectStopped('볼 권한이 없는 값이 있어서 반영할 수 없어요.', name);
    });

    it.each(READS)('응답이 없는 %s', async (name, fail) => {
      mount({ version: { ...draftVersion, name: '새 이름' } });
      fail(new Error('timeout'));
      await openApply();

      await expectStopped('바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.', name);
    });
  });

  describe('열 때부터 볼 권한이 없던 값은', () => {
    const HIDDEN: [string, Partial<LoadedVersion>, jest.Mock][] = [
      ['가격', { rules: null }, pricing.getRules],
      ['재고 연결과 판매 방식', { matchings: null }, readMatchings],
    ];

    function mountHidden(
      hidden: Partial<LoadedVersion>,
      version = draftVersion
    ) {
      addDraft();
      mount({ version, ...hidden, live: { ...active, ...hidden } });
    }

    it.each(HIDDEN)(
      '%s: 읽거나 보내지 않고, 보여 주지 못한다고 알린 뒤 반영한다',
      async (name, hidden, read) => {
        read.mockRejectedValue(
          Object.assign(new Error('forbidden'), { response: { status: 403 } })
        );
        mountHidden(hidden, { ...draftVersion, brand: '새 브랜드' });
        await openApply();

        const dialog = await screen.findByRole('alertdialog');
        expect(
          await within(dialog).findByText('1가지를 쇼핑몰에 반영할까요?')
        ).toBeTruthy();
        expect(
          within(dialog).getByText(
            `볼 권한이 없어서 여기에 보여 주지 못하는 값이 있어요: ${name}`
          )
        ).toBeTruthy();
        await confirm();

        expect(mockPublish).toHaveBeenCalledWith(
          expect.objectContaining({ versionId: 'ver-draft', heldStock: [] })
        );
        expect(read).not.toHaveBeenCalled();
        expect(mockReplaceRules).not.toHaveBeenCalled();
        expect(mockSaveMatchings).not.toHaveBeenCalled();
        expect(reopen).toHaveBeenCalledWith(null);
      }
    );

    it.each(HIDDEN)(
      '%s: 보이는 값이 그대로여도 바뀐 것이 없다고 하지 않는다',
      async (name, hidden) => {
        mountHidden(hidden);
        await openApply();

        expect(
          await screen.findByText('이대로 쇼핑몰에 반영할까요?')
        ).toBeTruthy();
        expect(
          screen.getByText(new RegExp(`값이 있어요: ${name}`))
        ).toBeTruthy();
        expect(screen.queryByText('바뀐 내용이 없어요')).toBeNull();
      }
    );

    it('판매 중인 재고 연결만 못 봤어도, 확인할 때 뺀 고친 값은 보내지 않는다고 알리고 보내지 않는다', async () => {
      addDraft();
      mount({ version: draftVersion, live: { ...active, matchings: null } });
      editSaleMode();
      readMatchings.mockClear();
      await openApply();

      expect(
        await screen.findByText(
          '볼 권한이 없어서 바꾼 재고 연결과 판매 방식은 반영하지 않아요. 반영하면 이 화면에서도 사라져요.'
        )
      ).toBeTruthy();
      await confirm();

      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({ versionId: 'ver-draft', heldStock: [] })
      );
      expect(readMatchings).not.toHaveBeenCalled();
    });
  });

  it('편집하는 동안 쇼핑몰의 판매가가 바뀌었으면 지금 판매가와 견주고 알린다', async () => {
    const [first, ...others] = active.rules?.basePriceRules ?? [];
    addDraft();
    mount({ version: draftVersion });
    pricing.getRules.mockResolvedValue({
      basePriceRules: [{ ...first, operationValue: 7000 }, ...others],
      membershipPriceRules: [],
    });
    await openApply();

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('7,000원')).toBeTruthy();
    expect(
      within(dialog).getByText(/이 화면의 값으로 바뀌어요: 값1 판매가/)
    ).toBeTruthy();
  });

  it('반영하기를 누르는 때에 이 화면이 쓸 수 없으면 보내지 않고 이유를 알린다', async () => {
    addDraft();
    const loaded = { ...active, version: draftVersion, live: active };
    const { rerender } = mount(loaded);
    editPrice();
    await openApply();
    await screen.findByRole('button', { name: '반영하기' });
    mockMe = 'other';
    rerender(
      <StrictMode>
        <ProductEditor loaded={loaded} onReopen={reopen} />
      </StrictMode>
    );
    await confirm();

    expect(mockPublish).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole('alertdialog')).getByText(
        BLOCK_REASONS.othersDraft
      )
    ).toBeTruthy();
  });

  it('반영하기를 누른 뒤 재고 연결을 읽는 동안 멈추면 반영하지 않고 이유를 알린다', async () => {
    addDraft();
    const loaded = { ...active, version: draftVersion, live: active };
    const { rerender } = mount(loaded);
    editPrice();
    editSaleMode();
    await openApply();
    await screen.findByRole('button', { name: '반영하기' });
    readMatchings.mockImplementation(async (ids) => {
      mockMe = 'other';
      rerender(
        <StrictMode>
          <ProductEditor loaded={loaded} onReopen={reopen} />
        </StrictMode>
      );

      return { data: ids.map(readStored) };
    });
    await confirm();

    expect(mockPublish).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole('alertdialog')).getByText(
        BLOCK_REASONS.othersDraft
      )
    ).toBeTruthy();
    expect(screen.queryByText(/반영됐는지 아직 알 수 없어요/)).toBeNull();
  });

  it('추가 상품만 바뀌어도 바뀐 내용으로 보여 준다', async () => {
    versions.getAddons.mockImplementation(async (_masterId, versionId) =>
      versionId === 'ver-draft'
        ? [
            {
              masterId: 'm-2',
              variantId: 'addon-1',
              label: null,
              sortOrder: 0,
              productName: '붓',
              optionText: '',
              price: 100,
              sellableQuantity: 1,
              thumbnail: null,
              isAddonOnly: true,
            },
          ]
        : []
    );
    mount({ version: draftVersion });
    await openApply();

    expect(await screen.findByText('추가 상품')).toBeTruthy();
  });
});

it('드래프트를 만드는 중에 나가면 보낸 저장은 끝내고 다른 화면의 주소는 바꾸지 않는다', async () => {
  let finish: () => void = () => undefined;
  mockCreateDraft.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 'ver-draft' });
      })
  );
  const { unmount } = mount();
  editPrice();
  await waitFor(() => expect(mockCreateDraft).toHaveBeenCalled(), {
    timeout: 2000,
  });
  unmount();
  window.history.replaceState(null, '', '/other');
  finish();

  await waitFor(() => expect(mockReplaceRules).toHaveBeenCalled());
  expect(window.location.pathname).toBe('/other');
});

it('주소를 바꿔도 뒤로 가기를 막는 항목은 남는다', async () => {
  mount();
  editPrice();
  await waitFor(
    () => expect(window.location.search).toBe('?versionId=ver-draft'),
    { timeout: 2000 }
  );

  navigateTo({ push: mockPush, replace: reopen }, '/other');

  expect(reopen).toHaveBeenCalledWith('/other');
});

it('판매 중 상품을 디지털로 바꾸면 드래프트에 저장한 뒤 한 번만 다시 연다', async () => {
  mount();
  fireEvent.click(screen.getByLabelText('디지털 상품처럼 재고를 세지 않아요'));
  expect(reopen).not.toHaveBeenCalled();

  await waitFor(() => expect(reopen).toHaveBeenCalled(), { timeout: 2000 });

  expect(mockUpdateVersion).toHaveBeenCalledWith(
    expect.objectContaining({
      versionId: 'ver-draft',
      dto: { fulfillmentKind: 'digital' },
    })
  );
  expect(reopen.mock.calls).toEqual([['ver-draft']]);
});

describe('상품을 고칠 권한 없이 가격이나 재고 연결만 고칠 수 있으면', () => {
  const NOTE = /은 여기서 고칠 수 있어요/;
  const REFUSED =
    '상품을 고칠 권한이 없어서 지금은 가격, 재고 연결과 판매 방식도 저장할 수 없어요.';

  beforeEach(() => {
    mockDenied = ['catalog.product.write'];
  });

  function mountOwn(
    draftOwnerId: string | null = 'me',
    others: Partial<LoadedEditor> = {}
  ) {
    addDraft();
    mount({ version: { ...draftVersion, draftOwnerId }, ...others });
  }

  it('내 드래프트에는 가격과 판매 방식을 저장하고 나머지는 볼 수만 있다', async () => {
    mountOwn('me', { live: undefined });

    expect(screen.getByLabelText(/^상품명/)).toHaveProperty('readOnly', true);
    expect(screen.getByLabelText('값1 판매가')).toHaveProperty(
      'readOnly',
      false
    );
    expect(screen.getByText(NOTE).textContent).toBe(
      '가격, 재고 연결과 판매 방식은 여기서 고칠 수 있어요.'
    );
    editPrice('1700');
    editSaleMode();
    await waitFor(() => expect(mockSaveMatchings).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });

    expect(mockReplaceRules).toHaveBeenCalledTimes(1);
    expect(mockUpdateVersion).not.toHaveBeenCalled();
    expect(mockTakeOver).not.toHaveBeenCalled();
    expect(mockCreateDraft).not.toHaveBeenCalled();
  });

  it('판매 중인 옵션의 판매 방식은 반영해야 바뀌므로 볼 수만 있고, 새 옵션은 고칠 수 있다', () => {
    const variants = draftVersion.variants.map((variant, index) =>
      index === 0
        ? { ...variant, optionValues: [{ id: 'v-9', optionGroupId: 'g-1' }] }
        : variant
    );
    const [group] = draftVersion.optionGroups;
    const values = group.values.map((value, index) =>
      index === 0 ? { ...value, id: 'v-9', displayName: '새 값' } : value
    );
    mount({
      version: {
        ...draftVersion,
        variants,
        optionGroups: [{ ...group, values }],
      },
    });

    expect(screen.getByLabelText('새 값 판매 방식')).toBeTruthy();
    expect(screen.queryByLabelText('값2 판매 방식')).toBeNull();
    expect(screen.getByLabelText('값2 판매가')).toBeTruthy();
    expect(screen.getByText(NOTE).textContent).toBe(
      '가격, 새 옵션의 재고 연결과 판매 방식은 여기서 고칠 수 있어요.'
    );
  });

  it('재고 연결 권한도 없으면 가격만 고칠 수 있다', () => {
    mockDenied = ['catalog.product.write', 'order.matching.write'];
    mountOwn();

    expect(screen.getByLabelText('값1 판매가')).toBeTruthy();
    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
    expect(screen.getByText(NOTE).textContent).toBe(
      '가격은 여기서 고칠 수 있어요.'
    );
  });

  it.each([
    ['작성자가 없는 드래프트', () => mountOwn(null)],
    ['드래프트가 없는 판매 중 상품', () => mount()],
  ])('%s: 볼 수만 있게 두고 이유를 알린다', (_name, open) => {
    open();

    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('가격과 재고 연결도 고칠 수 없으면 덧붙이지 않는다', () => {
    mockDenied = [
      'catalog.product.write',
      'order.matching.write',
      'catalog.price.write',
    ];
    mountOwn();

    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('반영하기 전에 읽다가 그만둔 확인', () => {
  it('다른 것을 읽지 못했으면 재고 연결은 읽지도 바꾸지도 않는다', async () => {
    let failAddons: (error: Error) => void = () => undefined;
    versions.getAddons.mockReturnValue(
      new Promise((_, reject) => {
        failAddons = reject;
      })
    );
    mount({ version: draftVersion });
    readMatchings.mockClear();
    await openApply();
    await act(async () => failAddons(new Error('timeout')));

    expect(
      await screen.findByText('바뀐 내용을 읽지 못했어요. 다시 눌러 주세요.')
    ).toBeTruthy();
    expect(readMatchings).not.toHaveBeenCalled();
  });
});
