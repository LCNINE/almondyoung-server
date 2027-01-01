/** @jest-environment jsdom */

import { StrictMode, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import {
  createFakeLocks,
  installLocks,
} from '@/features/mall/product-editor/lib/edit-lock.fixture';
import { ProductScreen } from '@/features/mall/product-editor/template/product-screen';
import type {
  MasterVersionDetailDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type { BulkUpsertMatchingItemDto } from '@/lib/types/dto/matching';
import ProductRegistrationClient from './product-registration.client';

const WRITER = [
  'catalog.product.read',
  'catalog.product.write',
  'catalog.price.write',
  'order.matching.write',
  'inventory.stock.read',
];
const SKUS = [
  { id: 's-pink', name: '젤 [핑크]', code: 'A1', currentStock: 3 },
  { id: 's-black', name: '젤 [블랙]', code: 'A2', currentStock: 0 },
  { id: 's-white', name: '젤 [화이트]', code: 'A3', currentStock: 7 },
  { id: 's-pink-2', name: '젤 [핑크]', code: 'A4', currentStock: 1 },
  { id: 's-glue', name: '글루', code: 'B1', currentStock: 2 },
];
const POLICY = {
  preStockSellable: true,
  alwaysSellableZeroStock: false,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};
const DRAFT = {
  id: 'ver-1',
  masterId: 'm-1',
  version: 1,
  status: 'draft',
  name: '새 상품',
};
const NAME = /^상품명/;

const mockCreate = jest.fn();
const mockCopy = jest.fn();
const mockMasters = jest.fn();
const mockDrafts = jest.fn();
const mockSearch = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockHeld: string[] = WRITER;
let mockVersion: MasterVersionDetailDto;
let mockLoadError: Error | null = null;
let mockMatchingError: Error | null = null;
let route: Promise<unknown> | null = null;
let lastVersion = 0;
const mockSentVersions: UpdateMasterVersionDto[] = [];
const mockSentMatchings: BulkUpsertMatchingItemDto[] = [];

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
    refresh: jest.fn(),
  }),
  useSearchParams: () => new URLSearchParams(window.location.search),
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
  useMe: () => ({ data: { id: 'me' } }),
}));
jest.mock('@/lib/services/users', () => ({
  useMyPermissions: () => ({
    isPending: false,
    isError: false,
    data: { roles: [], permissions: new Set(mockHeld) },
  }),
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    masters: {
      create: () => mockCreate(),
      copy: (...args: unknown[]) => mockCopy(...args),
      getListSummary: (query: unknown) => mockMasters(query),
    },
    versions: {
      listMyDrafts: (query: unknown) => mockDrafts(query),
      listByMaster: async () => [mockVersion],
      getById: async () => {
        if (mockLoadError) {
          throw mockLoadError;
        }

        return mockVersion;
      },
      update: async (
        _masterId: string,
        versionId: string,
        dto: UpdateMasterVersionDto
      ) => {
        if (versionId !== mockVersion.id) {
          return mockVersion;
        }

        mockSentVersions.push(dto);
        const added = dto.optionDiff?.add ?? [];
        const optionGroups = added.map((group, at) => ({
          id: `g-${at}`,
          displayName: group.displayName,
          sortOrder: at + 1,
          values: group.values.map((value, index) => ({
            id: `v-${index}`,
            optionGroupId: `g-${at}`,
            displayName: value.displayName,
            sortOrder: value.sortOrder ?? index + 1,
          })),
        }));
        const [variant] = mockVersion.variants;
        mockVersion = {
          ...mockVersion,
          name: dto.name ?? mockVersion.name,
          ...(optionGroups.length > 0 && {
            optionGroups,
            variants: optionGroups[0].values.map(({ id, optionGroupId }) => ({
              ...variant,
              id: `var-${id}`,
              isDefault: false,
              optionValues: [{ id, optionGroupId }],
            })),
          }),
        };

        return mockVersion;
      },
    },
    pricing: {
      versions: {
        getRules: async () => ({
          basePriceRules: [],
          membershipPriceRules: [],
        }),
      },
    },
  },
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: (query: unknown) => mockSearch(query) },
}));
jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: {
    getVariantMatchingBatch: async (ids: string[]) => {
      if (mockMatchingError) {
        throw mockMatchingError;
      }

      return {
        data: ids.map((variantId) => ({
          variantId,
          exists: false,
          matching: null,
          stockPolicy: POLICY,
          projection: null,
        })),
      };
    },
  },
}));
jest.mock('@/lib/api/domains/matching', () => ({
  matchingClient: {
    bulkUpsertVariantMatching: async ({
      items,
    }: {
      items: BulkUpsertMatchingItemDto[];
    }) => {
      mockSentMatchings.push(...items);

      return {
        data: items.map(({ variantId, links, policy }) => {
          const stockPolicy = { ...POLICY, ...policy };

          return {
            variantId,
            exists: true,
            stockPolicy,
            projection: null,
            matching: {
              variantId,
              status: 'matched',
              stockPolicy,
              isGift: false,
              links,
              createdAt: '',
              updatedAt: '',
            },
          };
        }),
      };
    },
  },
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));
jest.mock('@/features/mall/products-detail/template', () => ({
  __esModule: true,
  default: () => <p>지금 화면</p>,
}));
jest.mock('@/features/mall/product-editor/components/category-picker', () => ({
  CategoryPicker: () => null,
}));
jest.mock('@/features/mall/product-editor/components/shipping-section', () => ({
  ShippingSection: () => null,
}));
jest.mock('@/features/mall/product-editor/components/more-settings', () => ({
  MoreSettings: () => null,
}));
jest.mock('@/features/mall/products-detail/components/description', () => ({
  ProductDescriptionCard: () => null,
}));
jest.mock(
  '@/features/mall/products-detail/components/version-lifecycle-actions/bulk-session-notice',
  () => ({ BulkSessionNotice: () => null })
);

let client: QueryClient;

function App() {
  const [path, setPath] = useState('/mall/product-registration');
  mockReplace.mockImplementation((next: string) => {
    function open() {
      window.history.replaceState(null, '', next);
      setPath(next);
    }

    if (route) {
      void route.then(open);
    } else {
      open();
    }
  });
  const [, masterId] = path.match(/products-list\/(.+)\?versionId=/) ?? [];

  if (!masterId) {
    return <ProductRegistrationClient />;
  }

  return masterId === 'm-1' ? (
    <ProductScreen masterId={masterId} />
  ) : (
    <p>{path}</p>
  );
}

function mount() {
  return render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>
    </StrictMode>
  );
}

function hold(mock: jest.Mock) {
  const settle = {
    resolve: (_value: unknown): void => undefined,
    reject: (_error: Error): void => undefined,
  };
  mock.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      settle.resolve = resolve;
      settle.reject = reject;
    })
  );

  return settle;
}

function holdRoute() {
  let open = (_value: unknown): void => undefined;
  route = new Promise((resolve) => {
    open = resolve;
  });

  return () => act(async () => open(null));
}

function holdBack() {
  const back = window.history.back.bind(window.history);
  const spy = jest
    .spyOn(window.history, 'back')
    .mockImplementation(() => undefined);

  return {
    spy,
    release: () => {
      spy.mockRestore();
      back();
    },
  };
}

function wait(ms: number) {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function mountStock() {
  const mounted = mount();
  fireEvent.click(screen.getByText('창고에 있는 상품'));

  return mounted;
}

function goBack() {
  fireEvent.click(screen.getByText('← 방법 다시 고르기'));
}

function startBlank() {
  fireEvent.click(screen.getByText('창고에 없는 상품'));

  return screen.getByLabelText<HTMLInputElement>(NAME);
}

function type(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

async function pick(...codes: string[]) {
  for (const code of codes) {
    fireEvent.click(
      await screen.findByRole('checkbox', { name: new RegExp(code) })
    );
  }
}

function editorName() {
  return screen.findByLabelText<HTMLInputElement>(NAME, {
    selector: '#editor-name',
  });
}

function unload() {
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
  window.history.replaceState(null, '', '/mall/product-registration');
  mockHeld = WRITER;
  mockLoadError = null;
  mockMatchingError = null;
  route = null;
  DRAFT.id = `ver-${++lastVersion}`;
  mockSentVersions.length = 0;
  mockSentMatchings.length = 0;
  mockVersion = {
    ...DRAFT,
    status: 'draft',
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
        id: 'var-0',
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
  mockCreate.mockResolvedValue(DRAFT);
  mockDrafts.mockResolvedValue({ data: [], total: 0, page: 1, limit: 5 });
  mockMasters.mockResolvedValue({ data: [], total: 0, page: 1, limit: 20 });
  mockSearch.mockImplementation(
    async ({
      q,
      limit,
      offset,
    }: {
      q?: string;
      limit: number;
      offset: number;
    }) => {
      const found = SKUS.filter((sku) => !q || sku.name.includes(q));

      return {
        items: found.slice(offset, offset + limit),
        total: found.length,
        limit,
        offset,
        ...(q && { q }),
      };
    }
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  jest.restoreAllMocks();
  cleanup();
  client.clear();
});

describe('창고에 없는 상품', () => {
  it('열거나 누르기만 하면 만들지 않고, 첫 글자를 쓰면 한 번만 만든다', async () => {
    const created = hold(mockCreate);
    mount();
    const field = startBlank();
    await wait(50);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);

    act(() => {
      type(field, '젤');
      type(field, '젤 네');
    });
    type(field, '젤 네일');

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await act(async () => created.resolve(DRAFT));
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('만드는 동안 쓴 글자까지 편집 화면으로 가져가 저장한다', async () => {
    const created = hold(mockCreate);
    mount();
    const field = startBlank();
    type(field, '젤');
    type(field, '젤 네일');
    fireEvent.keyDown(field, { key: 'Enter' });
    await wait(50);

    expect(mockReplace).not.toHaveBeenCalled();

    await act(async () => created.resolve(DRAFT));
    const name = await editorName();

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith(
      `/mall/products-list/m-1?versionId=${DRAFT.id}`
    );
    expect(name.value).toBe('젤 네일');
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.selectionStart).toBe(4);
    expect(name.selectionEnd).toBe(4);
    expect(unload()).toBe(true);
    await waitFor(
      () => expect(mockSentVersions).toEqual([{ name: '젤 네일' }]),
      { timeout: 3000 }
    );
  });

  it('쓰는 동안에는 두고, 멈추면 옮긴다', async () => {
    mount();
    const field = startBlank();
    type(field, '젤');
    await wait(600);
    type(field, '젤 네');
    await wait(600);

    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.getByLabelText(NAME)).toBe(field);

    expect((await editorName()).value).toBe('젤 네');
  });

  it('칸을 벗어나면 옮긴다', async () => {
    mount();
    const field = startBlank();
    type(field, '젤');
    fireEvent.blur(field);
    await wait(400);

    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  it('한글을 조합하는 동안에는 만들기만 하고 옮기지 않는다', async () => {
    mount();
    const field = startBlank();
    fireEvent.compositionStart(field);
    type(field, 'ㅈ');
    await wait(1300);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();

    type(field, '젤');
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    await wait(50);
    expect(mockReplace).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field);

    expect((await editorName()).value).toBe('젤');
  });

  it('조합하는 채로 칸을 벗어나면 조합이 끝난 뒤에 옮긴다', async () => {
    mount();
    const field = startBlank();
    fireEvent.compositionStart(field);
    type(field, '저');
    fireEvent.blur(field);
    await wait(400);
    expect(mockReplace).not.toHaveBeenCalled();

    type(field, '젤');
    fireEvent.compositionEnd(field);
    expect((await editorName()).value).toBe('젤');
  });

  it('옮기기 직전에 조합을 시작하면 멈췄다가 다 쓴 이름으로 옮긴다', async () => {
    const back = holdBack();
    mount();
    const field = startBlank();
    type(field, '젤');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(back.spy).toHaveBeenCalledTimes(1));

    fireEvent.compositionStart(field);
    type(field, '젤ㄴ');
    back.release();
    await wait(1300);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(unload()).toBe(true);

    type(field, '젤네');
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect((await editorName()).value).toBe('젤네');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('편집 화면이 열리기 전까지 창 닫기를 막고, 그동안 쓴 글자도 가져간다', async () => {
    const openRoute = holdRoute();
    mount();
    const field = startBlank();
    type(field, '젤');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(unload()).toBe(true);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
    expect(unload()).toBe(true);

    type(field, '');
    expect(screen.queryByText('← 방법 다시 고르기')).toBeNull();
    type(field, '젤 네일');
    await openRoute();
    expect((await editorName()).value).toBe('젤 네일');
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  it('썼다가 모두 지우면 옮기지 않고, 다시 쓰면 같은 상품을 쓴다', async () => {
    mount();
    const field = startBlank();
    type(field, '젤');
    type(field, '');
    fireEvent.blur(field);
    await wait(1300);

    expect(mockReplace).not.toHaveBeenCalled();
    expect(unload()).toBe(false);

    type(field, '글루');
    fireEvent.keyDown(field, { key: 'Enter' });

    expect((await editorName()).value).toBe('글루');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('만들지 못하면 글자를 두고 알려 주고, 다시 시도를 눌러야 다시 만든다', async () => {
    mockCreate.mockRejectedValueOnce(new Error('timeout'));
    mount();
    const field = startBlank();
    type(field, '젤');
    expect(await screen.findByRole('alert')).toBeTruthy();

    type(field, '젤 네일');
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.blur(field);
    await wait(1300);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('젤 네일');

    fireEvent.click(screen.getByText('다시 시도'));

    expect((await editorName()).value).toBe('젤 네일');
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('편집 화면을 불러오지 못해도 쓴 이름을 지키고, 다시 불러오면 한 번만 넣는다', async () => {
    mockLoadError = new Error('network');
    const { unmount } = mount();
    const field = startBlank();
    type(field, '젤');
    fireEvent.keyDown(field, { key: 'Enter' });
    const retry = await screen.findByText('다시 시도');
    expect(unload()).toBe(true);

    mockLoadError = null;
    fireEvent.click(retry);
    expect((await editorName()).value).toBe('젤');
    await waitFor(() => expect(mockSentVersions).toHaveLength(1), {
      timeout: 3000,
    });

    unmount();
    mockVersion = { ...mockVersion, name: '글루' };
    client.clear();
    render(
      <QueryClientProvider client={client}>
        <ProductScreen masterId="m-1" />
      </QueryClientProvider>
    );
    expect((await editorName()).value).toBe('글루');
  });

  it('만들지 못한 뒤 복사도 실패해도 다시 시도할 수 있다', async () => {
    mockCreate.mockRejectedValueOnce(new Error('timeout'));
    mockCopy.mockRejectedValueOnce(new Error('timeout'));
    mockMasters.mockResolvedValue({
      data: [
        { masterId: 'm-9', versionId: 'v', name: '글루', thumbnail: null },
      ],
      total: 1,
      page: 1,
      limit: 20,
    });
    mount();
    type(startBlank(), '젤');
    await screen.findByRole('alert');
    goBack();
    fireEvent.click(screen.getByText('비슷한 상품 복사'));
    fireEvent.click(await screen.findByLabelText('글루 복사하기'));
    await screen.findByRole('alert');
    goBack();

    expect(startBlank().value).toBe('젤');
    fireEvent.click(screen.getByText('다시 시도'));
    expect((await editorName()).value).toBe('젤');
  });

  it('만드는 동안 화면을 떠나면 다시 데려오지 않는다', async () => {
    const created = hold(mockCreate);
    const { unmount } = mount();
    const field = startBlank();
    type(field, '젤');
    fireEvent.keyDown(field, { key: 'Enter' });
    unmount();
    await act(async () => created.resolve(DRAFT));
    await wait(50);

    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('떠날지 묻는 동안 다 만들어져도 옮기지 않고, 나가면 그대로 보내 준다', async () => {
    mockDrafts.mockResolvedValue({ data: [], total: 0, page: 1, limit: 5 });
    const created = hold(mockCreate);
    mount();
    const link = document.createElement('a');
    link.href = '/orders';
    document.body.append(link);
    const field = startBlank();
    type(field, '젤');
    fireEvent.blur(field);
    fireEvent.click(link);

    expect(
      await screen.findByText('아직 저장하지 못한 내용이 있어요')
    ).toBeTruthy();
    await act(async () => created.resolve(DRAFT));
    await wait(400);
    expect(mockReplace).not.toHaveBeenCalled();

    mockReplace.mockClear();
    fireEvent.click(screen.getByText('나가기'));
    await wait(100);

    const moves = [...mockReplace.mock.calls, ...mockPush.mock.calls];
    expect(moves).toEqual([['/orders']]);
    link.remove();
  });

  it('뒤로 가기에 시작 화면을 남기지 않는다', async () => {
    window.history.pushState(null, '', '/list');
    window.history.pushState(null, '', '/mall/product-registration');
    mount();
    const field = startBlank();
    type(field, '젤');
    let state: unknown = 'none';
    fireEvent.keyDown(field, { key: 'Enter' });
    const move = mockReplace.getMockImplementation();
    mockReplace.mockImplementation((path: string) => {
      state = window.history.state;
      move?.(path);
    });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));

    expect(state).toBeNull();
  });
});

describe('만든 상품의 편집 잠금', () => {
  const LOCK = 'product-editor:m-1';
  let locks: ReturnType<typeof createFakeLocks>;

  beforeEach(() => {
    locks = createFakeLocks();
    installLocks(locks);
  });

  afterEach(() => installLocks(undefined));

  it('편집 화면으로 가기 전에 잡고, 편집 화면에 그대로 넘긴다', async () => {
    const openRoute = holdRoute();
    let wasHeld = false;
    mount();
    const field = startBlank();
    type(field, '젤 네일');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
    wasHeld = locks.held.has(LOCK);
    await openRoute();
    const name = await editorName();

    expect(wasHeld).toBe(true);
    expect(name.value).toBe('젤 네일');
    expect(name.readOnly).toBe(false);
    expect(locks.held.has(LOCK)).toBe(true);
    expect(locks.request).toHaveBeenCalledTimes(1);
  });

  it('만드는 동안 떠나면 잡지 않고, 만든 뒤에 떠나면 놓는다', async () => {
    const created = hold(mockCreate);
    const first = mount();
    type(startBlank(), '젤');
    first.unmount();
    await act(async () => created.resolve(DRAFT));

    expect(locks.request).not.toHaveBeenCalled();

    const second = mount();
    type(startBlank(), '젤');
    await waitFor(() => expect(locks.held.has(LOCK)).toBe(true));
    second.unmount();

    await waitFor(() => expect(locks.held.has(LOCK)).toBe(false));
  });

  it('다른 탭이 먼저 잡았으면 볼 수만 있게 열고 쓴 글자를 넣지 않는다', async () => {
    locks.takeInOtherTab(LOCK);
    mount();
    const field = startBlank();
    type(field, '젤 네일');
    fireEvent.keyDown(field, { key: 'Enter' });
    const name = await editorName();

    expect(name.value).toBe('새 상품');
    expect(name.readOnly).toBe(true);
  });
});

it('만든 뒤에 다른 곳에서 먼저 고친 상품에는 쓴 글자를 넣지 않고 알린다', async () => {
  mockVersion = { ...mockVersion, brand: '다른 브랜드' };
  mount();
  const field = startBlank();
  type(field, '젤 네일');
  fireEvent.keyDown(field, { key: 'Enter' });
  const name = await editorName();
  await wait(1200);

  expect(name.value).toBe('새 상품');
  expect(mockSentVersions).toEqual([]);
  expect(jest.mocked(toast.error).mock.calls).toEqual([
    [
      '다른 곳에서 먼저 고친 상품이라서 처음에 쓴 내용을 넣지 않았어요.',
      expect.objectContaining({
        description: '쓴 상품명: 젤 네일',
        duration: Infinity,
      }),
    ],
  ]);
});

describe('창고에 있는 상품', () => {
  it('재고 3개를 고르면 옵션 3개와 연결 3개로 시작해 한 번에 저장한다', async () => {
    mountStock();
    await pick('A1', 'A3', 'A2');
    expect(screen.getByText('고른 재고 3개')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('상품 만들기'));

    expect((await editorName()).value).toBe('젤');
    await waitFor(() => expect(mockSentMatchings).toHaveLength(3), {
      timeout: 3000,
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockSentVersions).toHaveLength(1);
    expect(mockSentVersions[0]).toMatchObject({
      name: '젤',
      optionDiff: {
        add: [
          {
            displayName: '옵션',
            values: [
              { displayName: '핑크' },
              { displayName: '화이트' },
              { displayName: '블랙' },
            ],
          },
        ],
      },
    });
    expect(
      mockSentMatchings.map(({ variantId, links }) => [variantId, links])
    ).toEqual([
      ['var-v-0', [{ skuId: 's-pink', quantity: 1 }]],
      ['var-v-1', [{ skuId: 's-white', quantity: 1 }]],
      ['var-v-2', [{ skuId: 's-black', quantity: 1 }]],
    ]);
  });

  it('상품을 만들고 옮길 때까지 다른 길로 바꿀 수 없다', async () => {
    const created = hold(mockCreate);
    const openRoute = holdRoute();
    mountStock();
    await pick('A1', 'A2', 'A3');
    fireEvent.click(screen.getByText('상품 만들기'));
    const back = screen.getByText<HTMLButtonElement>('← 방법 다시 고르기');
    expect(back.disabled).toBe(true);

    await act(async () => created.resolve(DRAFT));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
    expect(back.disabled).toBe(true);
    expect(unload()).toBe(true);

    await openRoute();
    await waitFor(() => expect(mockSentMatchings).toHaveLength(3), {
      timeout: 3000,
    });
  });

  it('만들지 못하면 다른 길로 바꿀 수 있다', async () => {
    mockCreate.mockRejectedValueOnce(new Error('timeout'));
    mountStock();
    await pick('A1');
    fireEvent.click(screen.getByText('상품 만들기'));
    await screen.findByRole('alert');
    goBack();

    expect(startBlank()).toBeTruthy();
  });

  it('재고를 다시 읽지 못하면 고른 재고로 만들 수 없고, 다시 찾으면 만들 수 있다', async () => {
    mountStock();
    await pick('A1');
    mockSearch.mockRejectedValue(new Error('network'));
    await act(() => client.invalidateQueries());

    const button = screen.getByText<HTMLButtonElement>('상품 만들기');
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(screen.getByText('고른 재고 1개')).toBeTruthy();

    mockSearch.mockResolvedValue({
      items: SKUS,
      total: 5,
      limit: 20,
      offset: 0,
    });
    fireEvent.click(screen.getByText('다시 찾기'));
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it.each([
    [
      '고른 재고를 빼면',
      () => fireEvent.click(screen.getByText('모두 빼기')),
      0,
    ],
    [
      '찾는 말을 바꾸면',
      () => type(screen.getByLabelText('재고 이름이나 코드로 찾기'), '글루'),
      1,
    ],
  ])(
    '모두 고르는 동안 %s 늦게 온 재고를 넣지 않는다',
    async (_, change, left) => {
      mountStock();
      await pick('A1');
      type(screen.getByLabelText('재고 이름이나 코드로 찾기'), '젤');
      const all = await screen.findByText('찾은 4개 모두 고르기');
      const found = hold(mockSearch);
      fireEvent.click(all);
      change();
      const items = SKUS.slice(0, 4);
      await act(async () =>
        found.resolve({ items, total: 4, limit: 200, offset: 0, q: '젤' })
      );
      await wait(50);

      expect(screen.queryByText('고른 재고 4개')).toBeNull();
      expect(screen.queryAllByLabelText(/ 빼기$/)).toHaveLength(left);
    }
  );

  it('재고 연결을 읽을 수 없으면 고른 재고를 지키고, 다시 읽으면 연결한다', async () => {
    mockMatchingError = Object.assign(new Error('권한이 없습니다'), {
      statusCode: 403,
      response: { statusCode: 403, message: '권한이 없습니다' },
    });
    mountStock();
    await pick('A1', 'A2');
    fireEvent.click(screen.getByText('상품 만들기'));

    const retry = await screen.findByText('다시 시도');
    expect(screen.getByText(/고른 재고는 그대로 있어요/)).toBeTruthy();
    expect(document.querySelector('#editor-name')).toBeNull();
    expect(unload()).toBe(true);

    mockMatchingError = null;
    fireEvent.click(retry);
    expect((await editorName()).value).toBe('젤');
    await waitFor(() => expect(mockSentMatchings).toHaveLength(2), {
      timeout: 3000,
    });
  });

  it('가격을 고칠 권한이 없으면 여러 개로는 만들지 않고 이유를 알려 주며, 하나로는 만든다', async () => {
    mockHeld = WRITER.filter((key) => key !== 'catalog.price.write');
    mountStock();
    await pick('A1', 'A2');

    expect(screen.getByRole('button', { name: '상품 만들기' })).toHaveProperty(
      'disabled',
      true
    );
    expect(screen.getByRole('note').textContent).toContain(
      '재고를 여러 개 고르면 옵션이 생겨서'
    );

    fireEvent.click(
      screen.getByRole('button', { name: '젤 [블랙] (A2) 빼기' })
    );

    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: '상품 만들기' })).toHaveProperty(
      'disabled',
      false
    );
  });

  it('하나면 옵션 없이 재고 이름으로 시작한다', async () => {
    mountStock();
    await pick('B1');
    fireEvent.click(screen.getByText('상품 만들기'));

    expect((await editorName()).value).toBe('글루');
    await waitFor(() => expect(mockSentMatchings).toHaveLength(1), {
      timeout: 3000,
    });
    expect(mockSentMatchings[0]).toMatchObject({
      variantId: 'var-0',
      links: [{ skuId: 's-glue', quantity: 1 }],
    });
    expect(mockSentVersions).toEqual([{ name: '글루' }]);
  });

  it('상품명을 정할 수 없으면 비워 두고, 옵션과 연결은 저장한다', async () => {
    mountStock();
    await pick('A1', 'B1');
    fireEvent.click(screen.getByText('상품 만들기'));

    expect((await editorName()).value).toBe('');
    await waitFor(() => expect(mockSentMatchings).toHaveLength(2), {
      timeout: 3000,
    });
    expect(mockSentVersions[0]).not.toHaveProperty('name');
  });

  it('두 번 눌러도 한 번만 만들고, 만들지 못하면 고른 재고를 남긴다', async () => {
    const failed = hold(mockCreate);
    mountStock();
    await pick('A1', 'A2');
    const button = screen.getByText('상품 만들기');
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    fireEvent.click(button);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));

    await act(async () => failed.reject(new Error('timeout')));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('고른 재고 2개')).toBeTruthy();
    expect(mockCreate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('상품 만들기'));
    expect((await editorName()).value).toBe('젤');
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('찾는 말을 바꿔도 고른 재고는 남고, 하나씩 뺄 수 있다', async () => {
    mountStock();
    await pick('A1', 'A2');
    type(screen.getByLabelText('재고 이름이나 코드로 찾기'), '글루');
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: /A1/ })).toBeNull()
    );
    await pick('B1');

    expect(screen.getByText('고른 재고 3개')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('젤 [블랙] (A2) 빼기'));
    expect(screen.getByText('고른 재고 2개')).toBeTruthy();
  });

  it('찾은 재고를 모두 고른다', async () => {
    mountStock();
    type(screen.getByLabelText('재고 이름이나 코드로 찾기'), '젤');
    fireEvent.click(await screen.findByText('찾은 4개 모두 고르기'));

    expect(await screen.findByText('고른 재고 4개')).toBeTruthy();
  });

  it('찾는 말을 바꾼 직후에는 앞서 찾은 재고를 모두 고를 수 없다', async () => {
    mountStock();
    const search = screen.getByLabelText('재고 이름이나 코드로 찾기');
    type(search, '젤');
    const all =
      await screen.findByText<HTMLButtonElement>('찾은 4개 모두 고르기');

    type(search, '글루');
    fireEvent.click(all);
    expect(await screen.findByRole('checkbox', { name: /B1/ })).toBeTruthy();
    expect(screen.queryByText(/^고른 재고/)).toBeNull();

    type(search, '젤 ');
    const again =
      await screen.findByText<HTMLButtonElement>('찾은 4개 모두 고르기');
    expect(again.disabled).toBe(false);
  });

  it('이름이 같은 재고는 어느 것인지 알려 주고 만들지 않는다', async () => {
    mountStock();
    await pick('A1', 'A4');

    expect(screen.getByRole('alert').textContent).toContain('젤 [핑크]');
    fireEvent.click(screen.getByText('상품 만들기'));
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('재고를 찾지 못해도 다시 찾을 수 있고, 다른 길은 막지 않는다', async () => {
    mockSearch.mockRejectedValueOnce(new Error('network'));
    mountStock();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByText<HTMLButtonElement>('← 방법 다시 고르기').disabled
    ).toBe(false);

    fireEvent.click(screen.getByText('다시 찾기'));
    expect(await screen.findByRole('checkbox', { name: /A1/ })).toBeTruthy();
  });

  it.each(['inventory.stock.read', 'order.matching.write'])(
    '%s 권한이 없으면 보여 주지 않고 재고도 부르지 않는다',
    async (missing) => {
      mockHeld = WRITER.filter((key) => key !== missing);
      mount();
      await wait(50);

      expect(screen.queryByText('창고에 있는 상품')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(mockSearch).not.toHaveBeenCalled();
      expect(screen.getByText('창고에 없는 상품')).toBeTruthy();
    }
  );
});

describe('복사하기와 이어 쓰기', () => {
  const MASTER = {
    masterId: 'm-9',
    versionId: 'ver-9',
    name: '비슷한 젤',
    thumbnail: null,
    brand: null,
    optionGroupNames: [],
    variantCount: 1,
  };

  it('고른 상품을 한 번만 복사하고 그 상품을 연다', async () => {
    const copied = hold(mockCopy);
    mockMasters.mockResolvedValue({
      data: [MASTER],
      total: 1,
      page: 1,
      limit: 20,
    });
    mount();
    fireEvent.click(screen.getByText('비슷한 상품 복사'));
    expect(screen.getByText(/재고 연결은 복사하지 않아요/)).toBeTruthy();
    type(screen.getByLabelText('상품 이름으로 찾기'), '젤');
    await waitFor(() =>
      expect(mockMasters).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: '젤' })
      )
    );
    const button = await screen.findByLabelText('비슷한 젤 복사하기');
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await waitFor(() => expect(mockCopy).toHaveBeenCalledTimes(1));
    expect(mockCopy).toHaveBeenCalledWith('m-9', 'ver-9');

    await act(async () =>
      copied.resolve({ id: 'ver-10', masterId: 'm-10', name: '비슷한 젤' })
    );
    expect(
      await screen.findByText('/mall/products-list/m-10?versionId=ver-10')
    ).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('복사한 상품을 열 때까지 뒤로 갈 수 없다', async () => {
    const openRoute = holdRoute();
    mockCopy.mockResolvedValue({ id: 'ver-10', masterId: 'm-10', name: '' });
    mockMasters.mockResolvedValue({
      data: [MASTER],
      total: 1,
      page: 1,
      limit: 20,
    });
    mount();
    fireEvent.click(screen.getByText('비슷한 상품 복사'));
    fireEvent.click(await screen.findByLabelText('비슷한 젤 복사하기'));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));

    expect(
      screen.getByText<HTMLButtonElement>('← 방법 다시 고르기').disabled
    ).toBe(true);
    await openRoute();
    expect(await screen.findByText(/versionId=ver-10/)).toBeTruthy();
  });

  it('복사하지 못하면 알려 주고 다시 누를 수 있다', async () => {
    mockCopy.mockRejectedValueOnce(new Error('복사할 버전이 없어요'));
    mockCopy.mockResolvedValueOnce({
      id: 'ver-10',
      masterId: 'm-10',
      name: '',
    });
    mockMasters.mockResolvedValue({
      data: [MASTER],
      total: 1,
      page: 1,
      limit: 20,
    });
    mount();
    fireEvent.click(screen.getByText('비슷한 상품 복사'));
    fireEvent.click(await screen.findByLabelText('비슷한 젤 복사하기'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(mockCopy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('비슷한 젤 복사하기'));
    expect(await screen.findByText(/versionId=ver-10/)).toBeTruthy();
  });

  it('쓰던 상품을 최근 순으로 보여 주고 그 상품으로 보낸다', async () => {
    mockDrafts.mockResolvedValue({
      data: [
        {
          masterId: 'm-7',
          versionId: 'ver-7',
          name: '쓰던 젤',
          thumbnail: null,
          brand: null,
          productType: 'regular_sale',
          status: 'draft',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      limit: 5,
    });
    mount();
    const link = await screen.findByText('쓰던 젤');

    expect(link.closest('a')?.getAttribute('href')).toBe(
      '/mall/products-list/m-7?versionId=ver-7'
    );
    expect(
      screen
        .getByText(/모두 보기/)
        .closest('a')
        ?.getAttribute('href')
    ).toBe('/mall/my-drafts');
    expect(mockDrafts).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'updatedAt', order: 'desc' })
    );
  });

  it('쓰던 상품을 불러오지 못해도 다른 길은 쓸 수 있다', async () => {
    mockDrafts.mockRejectedValueOnce(new Error('network'));
    mount();

    fireEvent.click(await screen.findByText('다시 불러오기'));
    expect(await screen.findByText('쓰던 상품이 없어요.')).toBeTruthy();
    expect(screen.getByText(/모두 보기/)).toBeTruthy();
    expect(screen.getByText('창고에 없는 상품')).toBeTruthy();
  });
});
