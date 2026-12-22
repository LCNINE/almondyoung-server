/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'node:crypto';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, type ReactNode } from 'react';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { labelQueueClient } from '@/lib/api/domains/inventory/label-queue.client';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { movementClient } from '@/lib/api/domains/inventory/movement.client';
import { replenishmentClient } from '@/lib/api/domains/inventory/replenishment.client';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { warehousesClient } from '@/lib/api/domains/inventory/warehouses.client';
import { matchingClient } from '@/lib/api/domains/matching';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import type {
  StockSummaryByGroupResponseDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import {
  group,
  locationRow,
  sku,
  skuDetail,
  stockPage,
} from '../utils/__fixtures__/stock';
import InventoryStatusTemplate from './index';

jest.mock('next/navigation', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const listeners = new Set<() => void>();
  const replaceState = window.history.replaceState.bind(window.history);

  window.history.replaceState = (...args) => {
    replaceState(...args);
    listeners.forEach((listener) => listener());
  };

  return {
    usePathname: () => '/inventory/status',
    useSearchParams: () => {
      const search = react.useSyncExternalStore(
        (listener) => {
          listeners.add(listener);

          return () => listeners.delete(listener);
        },
        () => window.location.search
      );

      return react.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    getStockSummaryByGroup: jest.fn(),
    getStockSummarySuppliers: jest.fn(),
    getStockHistory: jest.fn(),
    getUnshippedOrders: jest.fn(),
    adjustStock: jest.fn(),
    getSkuWarehouseStock: jest.fn(),
  },
}));

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: { simple: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/label-queue.client', () => ({
  labelQueueClient: { list: jest.fn(), add: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/locations.client', () => ({
  locationsClient: { list: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/movement.client', () => ({
  movementClient: { moveImmediately: jest.fn() },
}));

jest.mock('@/lib/api/domains/matching', () => ({
  matchingClient: { updateVariantStockPolicy: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/replenishment.client', () => ({
  SKU_OVERRIDES_MAX_LIMIT: 500,
  replenishmentClient: {
    rules: { getSkuOverrides: jest.fn(), putSkuOverride: jest.fn() },
  },
}));

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: {
    getSku: jest.fn(),
    getSkus: jest.fn(),
    updateSku: jest.fn(),
    addBarcode: jest.fn(),
    deleteSku: jest.fn(),
  },
}));

jest.mock('@/lib/api/domains/inventory/sku-groups.client', () => ({
  skuGroupsClient: {
    getSkuGroupMembers: jest.fn(),
    deleteEmptySkuGroup: jest.fn(),
  },
}));

jest.mock('@/lib/api/domains/inventory/warehouses.client', () => ({
  warehousesClient: { getWarehouses: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let mockAllowed = true;
let mockHeld: string[] | null = null;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: ({ permission }: PermissionedAction) =>
      mockHeld
        ? jest
            .requireActual<
              typeof import('@/lib/auth/mutation-permission')
            >('@/lib/auth/mutation-permission')
            .requirementMet(new Set(mockHeld), permission)
        : mockAllowed,
    can: () => mockAllowed,
  }),
  useCanOpen: () => ({ status: 'ready', allowed: mockAllowed }),
  useCanRun: () => ({ status: 'ready', allowed: mockAllowed }),
}));

const load = jest.mocked(stocksClient.getStockSummaryByGroup);
const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const W3 = '33333333-3333-4333-8333-333333333333';
const GONE = '99999999-9999-4999-8999-999999999999';
const WAREHOUSE_KEY = 'inventory-status:warehouseId';
const SAVED_KEY = 'inventory-status:savedSearches';

const warehouse = (
  id: string,
  name: string,
  isSellable: boolean
): WarehouseDto => ({ id, name, isSellable, type: 'domestic', location: '' });

const two = group({
  skus: [sku(), sku({ skuId: 'sku-2', skuName: '속눈썹튜브' })],
});

let client: QueryClient;

function open(search = `?warehouseId=${W2}`) {
  window.history.replaceState(null, '', `/inventory/status${search}`);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });

  return render(
    <QueryClientProvider client={client}>
      <InventoryStatusTemplate />
    </QueryClientProvider>
  );
}

const calledWarehouses = () =>
  load.mock.calls.map(([query]) => query?.warehouseId);
const lastQuery = () => load.mock.calls.at(-1)?.[0];
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>('checkbox', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  jest.clearAllMocks();
  mockAllowed = true;
  mockHeld = null;
  window.localStorage.clear();
  load.mockResolvedValue(stockPage([two], { total: 60 }));
  jest
    .mocked(warehousesClient.getWarehouses)
    .mockResolvedValue([
      warehouse(W1, '중국 창고', false),
      warehouse(W2, '부천 물류창고', true),
      warehouse(W3, '둘째 창고', true),
    ]);
  jest
    .mocked(stocksClient.getStockSummarySuppliers)
    .mockResolvedValue({ data: [{ id: W1, name: '공급처 A' }] });
  jest.mocked(stocksClient.getStockHistory).mockResolvedValue([]);
  jest.mocked(stocksClient.getUnshippedOrders).mockResolvedValue({ items: [] });
  jest
    .mocked(stocksClient.getSkuWarehouseStock)
    .mockResolvedValue({ summary: null, details: [] });
  jest
    .mocked(skusClient.getSku)
    .mockImplementation(async (id) =>
      skuDetail({ id, name: id === 'sku-1' ? '필튜브' : '속눈썹튜브' })
    );
  jest.mocked(skusClient.updateSku).mockResolvedValue(skuDetail());
  jest.mocked(skuGroupsClient.getSkuGroupMembers).mockResolvedValue({
    groupId: 'g-1',
    groupName: '케이스 땅콩 브러쉬',
    totalMembers: 2,
    members: two.skus.map(({ skuId, skuName, skuCode }) => ({
      id: skuId,
      name: skuName,
      code: skuCode,
    })),
  });
  jest.mocked(labelQueueClient.list).mockResolvedValue([]);
  Element.prototype.scrollIntoView = jest.fn();
});

afterEach(() => {
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  client.clear();
});

describe('창고', () => {
  it('주소에 없으면 저장된 창고로 부르고 주소에 적는다', async () => {
    window.localStorage.setItem(WAREHOUSE_KEY, W3);
    open('');

    await screen.findByText('필튜브');
    expect(load.mock.calls.map(([query]) => query?.warehouseId)).toEqual([W3]);
    expect(window.location.search).toContain(W3);
  });

  it('저장된 것도 없으면 판매 창고 중 첫 번째로 부르고 전체는 없다', async () => {
    open('');

    await screen.findByText('필튜브');
    expect(load.mock.calls.map(([query]) => query?.warehouseId)).toEqual([W2]);

    const names = within(field('창고'))
      .getAllByRole('option')
      .map((option) => option.textContent);

    expect(names).toEqual(['중국 창고', '부천 물류창고', '둘째 창고']);
  });

  it.each([GONE, '깨진 값'])(
    '목록에 없는 저장값 %s 로는 한 번도 부르지 않는다',
    async (value) => {
      window.localStorage.setItem(WAREHOUSE_KEY, value);
      open('');

      await screen.findByText('필튜브');
      expect(calledWarehouses()).toEqual([W2]);
    }
  );

  it('주소의 창고가 사라졌으면 저장된 창고로 부른다', async () => {
    window.localStorage.setItem(WAREHOUSE_KEY, W3);
    open(`?warehouseId=${GONE}`);

    await screen.findByText('필튜브');
    expect(calledWarehouses()).toEqual([W3]);
    expect(window.location.search).toBe(`?warehouseId=${W3}`);
  });

  it('주소에 창고가 있어도 창고 목록 실패를 알리고 고른 조건과 창고를 지킨다', async () => {
    jest
      .mocked(warehousesClient.getWarehouses)
      .mockRejectedValueOnce(new Error('끊김'));
    open(`?warehouseId=${W3}`);

    expect((await screen.findByRole('alert')).textContent).toContain(
      '창고를 불러오지 못했어요'
    );
    await userEvent.click(box('미발송있는상품만표시'));
    expect(load).not.toHaveBeenCalled();

    await press('다시 시도');
    await screen.findByText('필튜브');
    expect(load.mock.calls.map(([query]) => query)).toEqual([
      expect.objectContaining({ warehouseId: W3, queue: ['unshipped'] }),
    ]);
  });

  it('창고가 하나도 없으면 고를 창고가 없다고 알린다', async () => {
    jest.mocked(warehousesClient.getWarehouses).mockResolvedValue([]);
    open('');

    await screen.findByText('고를 창고가 없어요');
  });

  it.each([
    ['비었을', () => Promise.resolve([])],
    ['실패했을', () => Promise.reject(new Error('끊김'))],
    ['오는 중일', () => new Promise<WarehouseDto[]>(() => {})],
  ])('창고 목록이 %s 때 검색과 초기화는 부르지 않는다', async (_, reply) => {
    jest.mocked(warehousesClient.getWarehouses).mockImplementation(reply);
    open('');

    await press('검색');
    await press('초기화');
    await press('검색');

    expect(load).not.toHaveBeenCalled();
  });

  it('고르면 바로 부르고 다음에 열 창고로 기억한다', async () => {
    open();
    await screen.findByText('필튜브');

    await userEvent.selectOptions(field('창고'), W3);

    await waitFor(() => expect(lastQuery()?.warehouseId).toBe(W3));
    expect(window.localStorage.getItem(WAREHOUSE_KEY)).toBe(W3);
  });

  it('처음 그리는 동안에는 주소를 바꾸지 않는다', async () => {
    const early: string[] = [];
    const replaceState = window.history.replaceState;
    let mounted = false;

    window.history.replaceState = (...args) => {
      if (!mounted) early.push(String(args[2]));

      replaceState.apply(window.history, args);
    };

    function AfterMount({ children }: { children: ReactNode }) {
      useEffect(() => {
        mounted = true;
      }, []);

      return children;
    }

    replaceState.call(
      window.history,
      null,
      '',
      `/inventory/status?q=a&warehouseId=${W2}`
    );
    client = new QueryClient();
    client.setQueryData(['warehouses'], [warehouse(W2, '부천 물류창고', true)]);
    render(
      <AfterMount>
        <QueryClientProvider client={client}>
          <InventoryStatusTemplate />
        </QueryClientProvider>
      </AfterMount>
    );
    await screen.findByText('필튜브');
    window.history.replaceState = replaceState;

    expect(early).toEqual([]);
    expect(window.location.search).toBe(`?warehouseId=${W2}&q=a`);
  });

  it('창고를 못 불러오면 알리고 다시 시도한다', async () => {
    jest
      .mocked(warehousesClient.getWarehouses)
      .mockRejectedValueOnce(new Error('끊김'));
    open('');

    expect((await screen.findByRole('alert')).textContent).toContain('창고');
    expect(load).not.toHaveBeenCalled();

    await press('다시 시도');
    await screen.findByText('필튜브');
  });

  it('입출고 목록 버튼은 지금 보고 있는 창고를 넘긴다', async () => {
    window.localStorage.setItem(WAREHOUSE_KEY, W3);
    open('');

    await screen.findByText('필튜브');
    expect(
      screen.getByRole('link', { name: '입출고 목록' }).getAttribute('href')
    ).toBe(`/inventory/status/events?warehouseId=${W3}`);
  });
});

describe('검색', () => {
  it('치는 동안은 부르지 않고 검색과 Enter 에서 부른다', async () => {
    open(`?warehouseId=${W2}&page=3`);
    await screen.findByText('필튜브');
    load.mockClear();

    await userEvent.type(field('검색어'), '브러쉬');
    await userEvent.type(field('옵션 검색'), '핑크');
    expect(load).not.toHaveBeenCalled();

    await press('검색');
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        search: '브러쉬',
        optionSearch: '핑크',
        page: 1,
      })
    );

    await userEvent.type(field('검색어'), '2{Enter}');
    await waitFor(() => expect(lastQuery()?.search).toBe('브러쉬2'));
  });

  it('같은 조건으로 다시 검색하면 새로 불러온다', async () => {
    open();
    await screen.findByText('필튜브');
    load.mockClear();

    await press('검색');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  });

  it.each([
    [
      '받으면',
      (resolve: (page: StockSummaryByGroupResponseDto) => void) =>
        resolve(stockPage([two])),
    ],
    [
      '실패하면',
      (_resolve: unknown, reject: (err: Error) => void) =>
        reject(new Error('끊김')),
    ],
  ])(
    '조회하는 동안 검색 버튼이 검색중이고 %s 돌아온다',
    async (_name, finish) => {
      let end = () => {};
      load.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            end = () => finish(resolve, reject);
          })
      );
      open();

      const button = await screen.findByRole('button', { name: '검색중...' });
      expect(button).toHaveProperty('disabled', true);
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect(screen.getByRole('button', { name: '초기화' })).toHaveProperty(
        'disabled',
        false
      );

      await act(async () => end());

      const back = await screen.findByRole('button', { name: '검색' });
      expect(back).toHaveProperty('disabled', false);
      expect(back.getAttribute('aria-busy')).toBe('false');
    }
  );

  it('조회 중 Enter 는 또 부르지 않고 친 글자를 남겨 끝난 뒤 검색할 수 있다', async () => {
    open();
    await screen.findByText('필튜브');
    let end = () => {};
    load.mockClear();
    load.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          end = () => resolve(stockPage([two]));
        })
    );
    await press('검색');
    await screen.findByRole('button', { name: '검색중...' });

    await userEvent.type(field('검색어'), '브러쉬{Enter}');
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => end());
    await screen.findByRole('button', { name: '검색' });
    expect(field('검색어').value).toBe('브러쉬');
    expect(load).toHaveBeenCalledTimes(1);

    await userEvent.type(field('검색어'), '{Enter}');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(lastQuery()?.search).toBe('브러쉬');
  });

  it('표기 방식은 바로 부르고 1쪽으로 가며 치던 검색어는 남긴다', async () => {
    open(`?warehouseId=${W2}&page=3`);
    await screen.findByText('필튜브');

    await userEvent.type(field('검색어'), '브러쉬');
    await userEvent.click(box('미발송있는상품만표시'));

    await waitFor(() =>
      expect(lastQuery()).toMatchObject({ queue: ['unshipped'], page: 1 })
    );
    expect(lastQuery()?.search).toBeUndefined();
    expect(field('검색어').value).toBe('브러쉬');
  });

  it('검색 칸을 하나씩 더하고 빼면 적용된 둘째 조건도 지운다', async () => {
    open();
    await screen.findByText('필튜브');

    await press('검색 칸 추가');
    await userEvent.selectOptions(field('두 번째 검색 기준'), 'supplier');
    await userEvent.type(field('두 번째 검색어'), 'A');
    await userEvent.type(field('두 번째 옵션 검색'), '핑크{Enter}');
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        search2: 'A',
        searchBy2: 'supplier',
        optionSearch2: '핑크',
      })
    );

    await press('검색 칸 빼기');
    await waitFor(() => expect(window.location.search).not.toContain('q2'));
    expect(window.location.search).not.toContain('optionSearch2');
    expect(screen.queryByLabelText('두 번째 검색어')).toBeNull();
  });

  it('둘째 칸을 빼도 적용 전 입력은 남고 조회에는 실리지 않는다', async () => {
    open(`?warehouseId=${W2}&q=old&q2=two`);
    await screen.findByText('필튜브');
    await userEvent.clear(field('검색어'));
    await userEvent.type(field('검색어'), 'unsent');
    await userEvent.selectOptions(field('공급처'), W1);

    await press('검색 칸 빼기');
    await waitFor(() => expect(lastQuery()?.search2).toBeUndefined());

    expect(lastQuery()?.search).toBe('old');
    expect(lastQuery()?.supplierId).toBeUndefined();
    expect(window.location.search).toBe(`?warehouseId=${W2}&q=old`);
    expect(field('검색어').value).toBe('unsent');
    expect(field('공급처').value).toBe(W1);

    act(() =>
      window.history.replaceState(
        null,
        '',
        `/inventory/status?warehouseId=${W2}&q=back`
      )
    );
    await waitFor(() => expect(field('검색어').value).toBe('back'));
  });

  it('초기화는 적용 전 입력까지 지우고 창고만 남긴다', async () => {
    open(
      `?warehouseId=${W3}&q=a&queue=unshipped&saleStatus=on_sale&sort=name_asc&page=2`
    );
    await screen.findByText('필튜브');
    await userEvent.type(field('옵션 검색'), '핑크');

    await press('초기화');

    await waitFor(() =>
      expect(window.location.search).toBe(`?warehouseId=${W3}`)
    );
    expect(field('검색어').value).toBe('');
    expect(field('옵션 검색').value).toBe('');
    expect(field('판매상태').value).toBe('');
  });

  it('정렬은 고르면 바로 부른다', async () => {
    open(`?warehouseId=${W2}&page=2`);
    await screen.findByText('필튜브');

    await userEvent.selectOptions(field('상품정렬'), 'name_asc');
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({ sort: 'name_asc', page: 1 })
    );

    await userEvent.selectOptions(field('상품내 옵션정렬'), 'stock_desc');
    await waitFor(() => expect(lastQuery()?.optionSort).toBe('stock_desc'));

    await userEvent.selectOptions(field('상품정렬'), '');
    await waitFor(() => expect(lastQuery()?.sort).toBeUndefined());
  });
});

describe('검색조건저장', () => {
  const save = async (name: string) => {
    await press('검색조건저장');
    await userEvent.type(field('조건 이름'), name);
    await press('저장');
  };

  it('저장한 조건을 고르면 돌아오고 창고는 그대로다', async () => {
    open(`?warehouseId=${W2}&queue=unshipped`);
    await screen.findByText('필튜브');
    await userEvent.type(field('검색어'), '브러쉬');

    await save('급한 것');
    expect(window.localStorage.getItem(SAVED_KEY)).not.toContain(W2);

    await userEvent.selectOptions(field('창고'), W3);
    await press('초기화');
    await press(/저장된 조건/);
    await userEvent.click(
      await screen.findByRole('menuitem', { name: '급한 것' })
    );

    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        warehouseId: W3,
        search: '브러쉬',
        queue: ['unshipped'],
      })
    );
    expect(field('검색어').value).toBe('브러쉬');
  });

  it('이름이 비면 저장하지 않고 같은 이름은 덮어쓸지 묻는다', async () => {
    open();
    await screen.findByText('필튜브');

    await press('검색조건저장');
    await press('저장');
    expect(screen.getByRole('alert').textContent).toBe(
      '조건 이름을 넣어 주세요'
    );

    await userEvent.type(field('조건 이름'), '하나');
    await press('저장');
    await save('하나');
    await press('덮어쓰기');

    expect(
      JSON.parse(window.localStorage.getItem(SAVED_KEY) ?? '[]')
    ).toHaveLength(1);
  });

  it('저장한 조건을 지운다', async () => {
    open();
    await screen.findByText('필튜브');
    await save('하나');

    await press(/저장된 조건/);
    await userEvent.click(
      await screen.findByRole('menuitem', { name: '하나 조건 지우기' })
    );

    expect(window.localStorage.getItem(SAVED_KEY)).toBe('[]');
  });

  it('저장소가 막혀도 화면이 열린다', async () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('막힘');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('막힘');
    });
    open('');

    await screen.findByText('필튜브');
    await userEvent.selectOptions(field('창고'), W3);
    await waitFor(() => expect(lastQuery()?.warehouseId).toBe(W3));
  });
});

describe('선택', () => {
  it('상품을 고르면 옵션 전부, 하나를 빼면 상품이 풀린다', async () => {
    open();
    await screen.findByText('필튜브');

    await userEvent.click(box('케이스 땅콩 브러쉬 선택'));
    expect(box('필튜브 선택').checked).toBe(true);
    expect(box('속눈썹튜브 선택').checked).toBe(true);
    expect(box('모두 선택').checked).toBe(true);
    expect(screen.getByText('선택 2개')).toBeTruthy();

    await userEvent.click(box('필튜브 선택'));
    expect(box('케이스 땅콩 브러쉬 선택').checked).toBe(false);
    expect(box('케이스 땅콩 브러쉬 선택').indeterminate).toBe(true);
    expect(screen.getByText('선택 1개')).toBeTruthy();
  });

  it('쪽을 넘겼다 돌아와도 선택은 비어 있다', async () => {
    open();
    await screen.findByText('필튜브');
    await userEvent.click(box('모두 선택'));

    await press('다음 쪽');
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    expect(screen.getByText('선택 0개')).toBeTruthy();

    await press('이전 쪽');
    await waitFor(() => expect(window.location.search).not.toContain('page'));
    expect(screen.getByText('선택 0개')).toBeTruthy();
  });
});

describe('표', () => {
  it('안정재고보다 적은 옵션 줄만 칠하고 상품 칸은 칠하지 않는다', async () => {
    load.mockResolvedValue(
      stockPage([
        group({
          skus: [
            sku({ belowSafetyStock: true, safetyStock: 2000 }),
            sku({ skuId: 'sku-2', skuName: '속눈썹튜브' }),
          ],
        }),
      ])
    );
    open();
    await screen.findByText('필튜브');

    const painted = (text: string) =>
      screen.getByText(text).closest('td')?.className.includes('bg-[#ffe7d4]');

    expect(painted('필튜브')).toBe(true);
    expect(painted('2,000')).toBe(true);
    expect(painted('속눈썹튜브')).toBe(false);
    expect(painted('케이스 땅콩 브러쉬')).toBe(false);

    const [first] = screen.getAllByRole('row').slice(1);
    const cells = within(first).getAllByRole<HTMLTableCellElement>('cell');

    expect(cells.at(-1)?.className).not.toContain('#ffe7d4');
    expect(cells.at(-1)?.rowSpan).toBe(2);
  });

  it('원가 권한이 없으면 원가·재고금액·합계금액이 없다', async () => {
    open();
    await screen.findByText('필튜브');

    expect(screen.queryByText('원가')).toBeNull();
    expect(screen.queryByText('재고금액')).toBeNull();
    expect(screen.queryByText(/합계금액/)).toBeNull();
    expect(screen.getByText('3,205개')).toBeTruthy();
  });

  it('원가 권한이 있으면 금액을 보이고 원가 없는 옵션은 - 다', async () => {
    load.mockResolvedValue(
      stockPage(
        [
          group({
            skus: [
              sku({ unitCost: 320, unitPrice: 900 }),
              sku({
                skuId: 'sku-2',
                skuName: '속눈썹튜브',
                safetyStock: 5,
                unitPrice: 900,
              }),
            ],
          }),
        ],
        { totalCostAmount: 0 }
      )
    );
    open();
    await screen.findByText('필튜브');

    expect(
      screen.getAllByRole('columnheader').map((cell) => cell.textContent)
    ).toEqual([
      '',
      '이미지',
      '상품',
      '옵션',
      '위치',
      '재고',
      '안정재고',
      '판매단가',
      '원가',
      '재고금액',
      '기능',
    ]);
    expect(screen.getByText('480,000원')).toBeTruthy();
    expect(screen.getByText('0원')).toBeTruthy();

    const second = screen.getAllByRole('row')[2];

    expect(within(second).getAllByText('-')).toHaveLength(2);
  });

  it('상품 정보와 미발송·부족·입고예정을 적고 0 은 적지 않는다', async () => {
    load.mockResolvedValue(
      stockPage([
        group({
          skus: [
            sku({
              unshippedQuantity: 1658,
              shortageQuantity: 158,
              incomingDate: '2026-12-28',
              incomingQuantity: 3000,
            }),
            sku({ skuId: 'sku-2', skuName: '속눈썹튜브' }),
          ],
        }),
      ])
    );
    open();
    await screen.findByText('필튜브');

    expect(screen.getByText('상품코드 PN00389')).toBeTruthy();
    expect(screen.getByText('등록일자 2026-03-12')).toBeTruthy();
    expect(screen.getByText('공급처 공급처 A')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /미발송/ })).toHaveLength(1);
    expect(screen.getByText(/158개 부족/)).toBeTruthy();
    expect(screen.getByText('입고예정 2026-12-28 · 3,000개')).toBeTruthy();
    expect(screen.queryByText('미발송 있는 상품')).toBeNull();
    expect(screen.queryByText('부족 수량 합계')).toBeNull();
  });

  it('줄의 버튼과 미발송 숫자가 저마다의 창을 연다', async () => {
    load.mockResolvedValue(
      stockPage([group({ skus: [sku({ unshippedQuantity: 3 })] })])
    );
    open();
    await screen.findByText('필튜브');

    await press('케이스 땅콩 브러쉬 조정');
    expect(
      await screen.findByRole('dialog', { name: '재고조정' })
    ).toBeTruthy();
    await userEvent.keyboard('{Escape}');

    await press('케이스 땅콩 브러쉬 입고');
    expect(
      await screen.findByRole('dialog', { name: '상품 입고' })
    ).toBeTruthy();
    await userEvent.keyboard('{Escape}');

    await press('케이스 땅콩 브러쉬 출고');
    expect(
      await screen.findByRole('dialog', { name: '상품 출고' })
    ).toBeTruthy();
    await userEvent.keyboard('{Escape}');

    await press('필튜브 내역');
    await screen.findByRole('dialog', { name: '옵션 내역' });
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');

    await press(/미발송 3개/);
    await screen.findByRole('dialog', { name: '옵션 내역' });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);

    await press('옵션 수정');
    await screen.findByRole('dialog', { name: '옵션 수정' });
    expect(screen.queryByRole('dialog', { name: '옵션 내역' })).toBeNull();
    await userEvent.keyboard('{Escape}');

    await press('필튜브 수정');
    await screen.findByRole('dialog', { name: '옵션 수정' });
    await userEvent.keyboard('{Escape}');

    await press('케이스 땅콩 브러쉬 재고연동');
    await screen.findByRole('dialog', { name: '재고연동' });
  });

  it('조정 권한이 없으면 조정 버튼을 끈다', async () => {
    mockAllowed = false;
    open();
    await screen.findByText('필튜브');

    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);
  });

  it.each([
    ['inventory.stock.adjust', false, true, false],
    ['inventory.master.write', true, true, true],
    ['inventory.master.read,inventory.master.write', false, true, true],
    ['inventory.stock.operate', true, false, true],
  ])(
    '%s 만 있으면 그 권한으로 되는 버튼만 켠다',
    async (held, adjustOff, inOff, outOff) => {
      mockHeld = held.split(',');
      open();
      await screen.findByText('필튜브');

      expect(
        ['조정', '입고', '출고'].map((name) =>
          screen
            .getByRole('button', { name: `케이스 땅콩 브러쉬 ${name}` })
            .hasAttribute('disabled')
        )
      ).toEqual([adjustOff, inOff, outOff]);
    }
  );

  it.each([
    ['inventory.stock.adjust', true],
    ['inventory.master.write', false],
  ])('%s 만 있을 때 재고연동과 수정을 끈다: %s', async (held, off) => {
    mockHeld = [held];
    open();
    await screen.findByText('필튜브');

    for (const name of ['케이스 땅콩 브러쉬 재고연동', '필튜브 수정']) {
      expect(screen.getByRole('button', { name })).toHaveProperty(
        'disabled',
        off
      );
    }
  });

  it('모두 바꾸면 결과 창 없이 상품 이름과 개수로 알린다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 재고연동');
    await userEvent.click(
      await screen.findByRole('radio', { name: /계속 팔아요/ })
    );
    await press('저장');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '케이스 땅콩 브러쉬 옵션 2개의 재고연동을 바꿨어요'
      )
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('건너뛴 옵션이 있으면 결과 창에 이유를 보인다', async () => {
    jest
      .mocked(skusClient.getSku)
      .mockImplementation(async (id) =>
        skuDetail(
          id === 'sku-1'
            ? { id, name: '필튜브', stockType: 'drop_shipped' }
            : { id, name: '속눈썹튜브' }
        )
      );
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 재고연동');
    await userEvent.click(
      await screen.findByRole('radio', { name: /계속 팔아요/ })
    );
    await press('저장');

    expect(await screen.findByText('1개 완료')).toBeTruthy();
    expect(
      screen.getByText(
        '케이스 땅콩 브러쉬 · 필튜브 · 직배송·위탁 옵션은 바꾸지 않았어요'
      )
    ).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('일부가 실패하면 결과 창을 보이고 목록을 다시 불러온다', async () => {
    jest
      .mocked(skusClient.updateSku)
      .mockRejectedValueOnce(
        new CustomError({ message: 'SKU not found', statusCode: 404 })
      );
    open();
    await screen.findByText('필튜브');
    const before = load.mock.calls.length;
    await press('케이스 땅콩 브러쉬 재고연동');
    await userEvent.click(
      await screen.findByRole('radio', { name: /계속 팔아요/ })
    );
    await press('저장');

    expect(await screen.findByText('1개 완료')).toBeTruthy();
    expect(
      screen.getByText(
        '케이스 땅콩 브러쉬 · 필튜브 · 지워진 옵션이에요. 목록을 새로 불러와 주세요'
      )
    ).toBeTruthy();
    expect(jest.mocked(skusClient.updateSku).mock.calls).toEqual([
      ['sku-1', { stockType: 'infinite' }],
      ['sku-2', { stockType: 'infinite' }],
    ]);
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(before));
    await press('닫기');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('내역을 연 채 목록이 새로 읽히면 재고와 가용재고도 따라 바뀐다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('필튜브 내역');
    await screen.findByRole('dialog', { name: '옵션 내역' });

    load.mockResolvedValue(
      stockPage([
        group({ skus: [sku({ onHandQuantity: 77, unshippedQuantity: 7 })] }),
      ])
    );
    await act(() => client.invalidateQueries({ queryKey: ['stocks'] }));

    expect(await screen.findByText(/가용재고 수량 70 개/)).toBeTruthy();
    expect(screen.getByText('77 개')).toBeTruthy();
  });

  it('내역을 연 옵션이 새 목록에 없으면 창은 두고 옛 재고를 지운다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('필튜브 내역');
    await screen.findByRole('dialog', { name: '옵션 내역' });
    const numbers = () =>
      within(screen.getByRole('table', { name: '재고' }))
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    const before = numbers();
    expect(before[0]).toBe('1,500 개');

    let finish = () => {};
    load.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve(stockPage([]))))
    );
    act(() => void client.invalidateQueries({ queryKey: ['stocks'] }));
    await screen.findByText('검색중...');
    expect(numbers()).toEqual(before);

    await act(async () => finish());
    await waitFor(() => expect(numbers()).toEqual(['-', '-', '-']));
    expect(screen.getByText('미발송 내역 · 가용재고 수량 -')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '옵션 내역' })).toBeTruthy();
  });

  it('이름을 고치면 창을 닫고 알린 뒤 목록을 다시 불러온다', async () => {
    open();
    await screen.findByText('필튜브');
    const before = load.mock.calls.length;
    await press('필튜브 수정');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '저장' })).toHaveProperty(
        'disabled',
        false
      )
    );
    await userEvent.type(field('옵션명'), ' 대');
    await press('저장');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('옵션 정보를 바꿨어요')
    );
    expect(jest.mocked(skusClient.updateSku).mock.calls).toEqual([
      ['sku-1', { name: '필튜브 대' }],
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(before));
  });

  describe('저장 한 번에 목록과 공급처를 한 번만 다시 읽는다', () => {
    const suppliers = jest.mocked(stocksClient.getStockSummarySuppliers);
    const adjust = jest.mocked(stocksClient.adjustStock);
    const simple = jest.mocked(inboundClient.simple);
    const putRule = jest.mocked(replenishmentClient.rules.putSkuOverride);
    const settle = () =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    const start = async () => {
      jest.mocked(stocksClient.getSkuWarehouseStock).mockResolvedValue({
        summary: null,
        details: [
          {
            locationId: 'loc-a',
            locationCode: 'A',
            locationName: 'A',
            stockState: 'ON_HAND',
            quantity: 1500,
          },
        ],
      });
      jest
        .mocked(replenishmentClient.rules.getSkuOverrides)
        .mockResolvedValue({ items: [] });
      const view = open();
      await screen.findByText('필튜브');
      await settle();
      load.mockClear();
      suppliers.mockClear();

      return view;
    };
    const readOnce = async () => {
      await settle();
      expect(load).toHaveBeenCalledTimes(1);
      expect(suppliers).toHaveBeenCalledTimes(1);
    };
    const changeBoth = async () => {
      await press('케이스 땅콩 브러쉬 조정');
      await userEvent.type(field('필튜브 현재재고변경'), '1499');
      await userEvent.type(field('필튜브 안정재고변경'), '7');
      await userEvent.selectOptions(field('사유'), '분실');
      await press('변경하기');
    };

    beforeEach(() => {
      adjust.mockReset();
      simple.mockReset();
      putRule.mockReset();
    });

    it('재고와 안정재고를 함께 바꾸면 규칙도 새로 읽게 한다', async () => {
      let finish = () => {};
      putRule.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () =>
            resolve({
              skuId: 'sku-1',
              skuCode: 'C-1',
              skuName: '필튜브',
              mode: 'auto',
              excludedUntil: null,
              safetyStock: 7,
              alpha: null,
              memo: null,
              updatedAt: '2026-12-01T00:00:00.000Z',
            });
        })
      );
      await start();
      client.setQueryData(['replenishment', 'rules'], {});
      await changeBoth();
      await waitFor(() => expect(putRule).toHaveBeenCalledTimes(1));
      await settle();
      expect(adjust).toHaveBeenCalledTimes(1);
      expect(load).not.toHaveBeenCalled();

      await act(async () => finish());
      await readOnce();
      expect(
        client.getQueryState(['replenishment', 'rules'])?.isInvalidated
      ).toBe(true);
    });

    it('일부가 실패해도', async () => {
      putRule.mockRejectedValue(new Error('끊김'));
      await start();
      await changeBoth();
      await screen.findByRole('alert');

      expect(adjust).toHaveBeenCalledTimes(1);
      await readOnce();
    });

    it('저장 중 창이 닫혀도', async () => {
      let finish = () => {};
      adjust.mockReturnValueOnce(
        new Promise((resolve) => (finish = () => resolve(undefined)))
      );
      await start();
      await press('케이스 땅콩 브러쉬 조정');
      await userEvent.type(field('필튜브 현재재고변경'), '1499');
      await userEvent.selectOptions(field('사유'), '분실');
      await press('변경하기');
      await waitFor(() => expect(adjust).toHaveBeenCalled());
      act(() =>
        window.history.replaceState(
          null,
          '',
          `/inventory/status?warehouseId=${W3}`
        )
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await settle();
      load.mockClear();
      suppliers.mockClear();

      await act(async () => finish());
      await readOnce();
    });

    it.each([
      ['입고', '입고하기', () => simple],
      ['출고', '출고하기', () => adjust],
    ])('%s 도', async (name, button, api) => {
      await start();
      await press(`케이스 땅콩 브러쉬 ${name}`);
      await userEvent.type(field(`필튜브 ${name}수량`), '3');
      await press(button);
      await waitFor(() => expect(api()).toHaveBeenCalledTimes(1));

      await readOnce();
    });

    const askAgain = async () => {
      const time = new Date(Date.now() - 60_000).toISOString();
      jest.mocked(stocksClient.getStockHistory).mockResolvedValue([
        {
          id: 'e-1',
          skuId: 'sku-1',
          transitionType: 'RECEIVE',
          toWarehouseId: W2,
          toState: 'ON_HAND',
          quantity: 3,
          occurredAt: time,
          recordedAt: time,
          eventStatus: 'POSTED',
        },
      ]);
      await start();
      await press('케이스 땅콩 브러쉬 입고');
      await userEvent.type(field('필튜브 입고수량'), '3');
      await press('입고하기');
      await screen.findByText(/또 입고할까요/);
      await settle();
      expect(load).not.toHaveBeenCalled();
    };

    it('물음을 거쳐 또 입고해도', async () => {
      await askAgain();
      await press('또 입고');
      await waitFor(() => expect(simple).toHaveBeenCalledTimes(1));

      await readOnce();
    });

    it('물음에서 취소하면 읽지 않고', async () => {
      await askAgain();
      await press('취소');
      await settle();

      expect(simple).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
    });

    it('등록되지 않은 바코드면 읽지 않고', async () => {
      await start();
      jest.mocked(skusClient.getSkus).mockResolvedValue({
        items: [],
        total: 0,
        limit: 10,
        offset: 0,
      });
      await press('케이스 땅콩 브러쉬 입고');
      await userEvent.click(screen.getByRole('tab', { name: /바코드/ }));
      await userEvent.type(field('바코드 번호'), '8801{Enter}');
      await screen.findByText(/등록되지 않은 바코드예요/);
      await settle();

      expect(load).not.toHaveBeenCalled();
    });

    it.each([
      ['조정', '필튜브 현재재고변경', '변경하기'],
      ['출고', '필튜브 출고수량', '출고하기'],
    ])('%s 전에 재고가 바뀐 것을 알고 멈춰도', async (name, input, button) => {
      await start();
      jest.mocked(stocksClient.getSkuWarehouseStock).mockResolvedValue({
        summary: null,
        details: [
          {
            locationId: 'loc-a',
            locationCode: 'A',
            locationName: 'A',
            stockState: 'ON_HAND',
            quantity: 2,
          },
        ],
      });
      await press(`케이스 땅콩 브러쉬 ${name}`);
      await userEvent.type(field(input), '3');
      if (name === '조정') {
        await userEvent.selectOptions(field('사유'), '분실');
      }
      await press(button);
      await screen.findByRole('alert');

      expect(adjust).not.toHaveBeenCalled();
      await readOnce();
    });

    it('재고연동도 옵션을 다시 읽지 않고', async () => {
      await start();
      await press('케이스 땅콩 브러쉬 재고연동');
      await userEvent.click(
        await screen.findByRole('radio', { name: /계속 팔아요/ })
      );
      await press('저장');
      await waitFor(() => expect(toast.success).toHaveBeenCalled());

      await readOnce();
      expect(skusClient.getSku).toHaveBeenCalledTimes(4);
    });

    it('바코드 추가도', async () => {
      jest
        .mocked(skusClient.addBarcode)
        .mockResolvedValue({ id: 'b', barcode: '8801', isPrimary: false });
      await start();
      await press('필튜브 수정');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '저장' })).toHaveProperty(
          'disabled',
          false
        )
      );
      await userEvent.type(field('바코드 추가'), '8801{Enter}');
      await screen.findByText('8801 바코드를 추가했어요');

      await readOnce();
    });
  });

  it('조정이 끝나면 창을 닫고 알린 뒤 목록을 다시 불러온다', async () => {
    jest.mocked(stocksClient.getSkuWarehouseStock).mockResolvedValue({
      summary: null,
      details: [
        {
          locationId: 'loc-a',
          locationCode: 'A',
          locationName: 'A',
          stockState: 'ON_HAND',
          quantity: 1500,
        },
      ],
    });
    open();
    await screen.findByText('필튜브');
    const before = load.mock.calls.length;
    await press('케이스 땅콩 브러쉬 조정');
    await userEvent.type(field('필튜브 현재재고변경'), '1499');
    await userEvent.selectOptions(field('사유'), '분실');
    await press('변경하기');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '재고를 필튜브 1,499개로 바꿨어요'
      )
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stocksClient.adjustStock).toHaveBeenCalledTimes(1);
    expect(stocksClient.adjustStock).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: W2, delta: -1 })
    );
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(before));
  });

  it.each([
    ['반영되면', null, '반영됐어요', 'success'],
    ['거절되면', 404, '반영되지 않았어요. 없는 상품', 'error'],
  ] as const)(
    '다시 확인한 입고가 %s 창을 닫고 알린 뒤 목록을 다시 불러온다',
    async (_name, statusCode, text, tone) => {
      const simple = jest.mocked(inboundClient.simple);
      simple.mockReset();
      simple.mockRejectedValueOnce(new Error('끊김'));
      open();
      await screen.findByText('필튜브');
      await press('케이스 땅콩 브러쉬 입고');
      await userEvent.type(field('필튜브 입고수량'), '3');
      await press('입고하기');
      await screen.findByRole('button', { name: '다시 확인' });
      await waitFor(() => expect(client.isFetching()).toBe(0));

      if (statusCode) {
        simple.mockRejectedValueOnce(
          new CustomError({ message: '없는 상품', statusCode })
        );
      }
      const before = load.mock.calls.length;
      await press('다시 확인');

      await waitFor(() =>
        expect(toast[tone]).toHaveBeenCalledWith(
          `부천 물류창고 필튜브 3개 입고가 ${text}`
        )
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(simple).toHaveBeenCalledTimes(2);
      await waitFor(() =>
        expect(load.mock.calls.length).toBeGreaterThan(before)
      );
    }
  );

  it('원가 권한이 없으면 입고 창에도 원가가 없다', async () => {
    mockAllowed = false;
    mockHeld = ['inventory.stock.operate'];
    load.mockResolvedValue(
      stockPage([group({ skus: [sku({ unitCost: 2100 })] })], {
        totalCostAmount: 1,
      })
    );
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 입고');
    await screen.findByRole('dialog', { name: '상품 입고' });

    expect(screen.queryByText('원가')).toBeNull();
    expect(screen.queryByText('2,100원')).toBeNull();
  });
});

describe('불러오기', () => {
  it('새 조건을 불러오는 동안 옛 줄은 고르거나 조정할 수 없다', async () => {
    open();
    await screen.findByText('필튜브');

    let finish: (page: StockSummaryByGroupResponseDto) => void = () => {};
    load.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await userEvent.click(box('미발송있는상품만표시'));

    expect(box('필튜브 선택').disabled).toBe(true);
    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);

    await act(async () => finish(stockPage([two])));
    await waitFor(() => expect(box('필튜브 선택').disabled).toBe(false));
  });

  it('연결이 끊긴 채 창고를 바꾸면 이전 창고의 줄을 고칠 수 없다', async () => {
    open();
    await screen.findByText('필튜브');
    act(() => onlineManager.setOnline(false));

    await userEvent.selectOptions(field('창고'), W3);

    await waitFor(() => expect(window.location.search).toContain(W3));
    expect(calledWarehouses()).toEqual([W2]);
    expect(box('필튜브 선택').disabled).toBe(true);
    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);
  });

  it('연결이 끊긴 채 다시 검색해도 고칠 수 없다', async () => {
    open();
    await screen.findByText('필튜브');
    act(() => onlineManager.setOnline(false));

    await press('검색');

    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);
  });

  it('창고 목록이 사라지면 이전 표와 합계, 열린 조정 창을 치운다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 조정');
    await screen.findByRole('dialog', { name: '재고조정' });

    act(() => client.setQueryData(['warehouses'], []));

    await waitFor(() => expect(screen.queryByText('필튜브')).toBeNull());
    expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull();
    expect(screen.queryByText(/합계수량/)).toBeNull();
    expect(screen.queryByText(/총 1상품/)).toBeNull();
    expect(screen.getByText('고를 창고가 없어요')).toBeTruthy();
  });

  it('연결이 끊긴 채 창고가 바뀌면 열린 조정 창도 닫는다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 조정');
    await screen.findByRole('dialog', { name: '재고조정' });
    act(() => onlineManager.setOnline(false));

    act(() =>
      window.history.replaceState(
        null,
        '',
        `/inventory/status?warehouseId=${W3}`
      )
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull()
    );
    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);
    expect(stocksClient.adjustStock).not.toHaveBeenCalled();
  });

  it.each([
    ['케이스 땅콩 브러쉬 재고연동', '재고연동'],
    ['필튜브 수정', '옵션 수정'],
    ['필튜브 내역', '옵션 내역'],
  ])('창고가 바뀌면 %s 로 연 창도 닫는다', async (name, title) => {
    open();
    await screen.findByText('필튜브');
    await press(name);
    await screen.findByRole('dialog', { name: title });

    act(() =>
      window.history.replaceState(
        null,
        '',
        `/inventory/status?warehouseId=${W3}`
      )
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('결과가 없으면 없다고, 오류면 오류라고 알리고 다시 시도한다', async () => {
    load.mockResolvedValueOnce(stockPage([]));
    open();
    await screen.findByText('조건에 맞는 상품이 없어요');

    load.mockRejectedValueOnce(new Error('서버가 답하지 않아요'));
    await userEvent.click(box('재고있는상품만표시'));

    expect((await screen.findByRole('alert')).textContent).toContain(
      '서버가 답하지 않아요'
    );
    expect(screen.queryByText('조건에 맞는 상품이 없어요')).toBeNull();
    expect(screen.queryByText(/총 0/)).toBeNull();

    await press('다시 시도');
    await screen.findByText('필튜브');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('새로고침이 실패하면 남은 줄로 조정할 수 없다', async () => {
    open();
    await screen.findByText('필튜브');
    load.mockRejectedValueOnce(new Error('끊김'));

    await press('검색');

    await screen.findByRole('alert');
    expect(screen.getByText('필튜브')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);
  });

  it('결과가 줄어 지금 쪽이 비면 마지막 쪽으로 간다', async () => {
    load.mockImplementation(async (query) =>
      query?.page === 5
        ? stockPage([], { total: 25 })
        : stockPage([two], { total: 25 })
    );
    open(`?warehouseId=${W2}&page=5`);

    await screen.findByText('필튜브');
    expect(lastQuery()?.page).toBe(2);
    expect(window.location.search).toContain('page=2');
  });

  it('뒤로 가 조건이 바뀌면 열려 있던 창을 닫는다', async () => {
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 조정');
    await screen.findByRole('dialog', { name: '재고조정' });

    act(() =>
      window.history.replaceState(
        null,
        '',
        `/inventory/status?warehouseId=${W3}`
      )
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull()
    );
  });
});

it('검색 칸의 Enter 는 화면을 다시 열지 않는다', async () => {
  open();
  await screen.findByText('필튜브');

  const form = field('검색어').closest('form');

  expect(form).not.toBeNull();
  if (form) expect(fireEvent.submit(form)).toBe(false);
});

it('툴바에 엑셀다운로드와 바코드 인쇄가 있다', async () => {
  open();
  await screen.findByText('필튜브');

  const excel = screen.getByRole<HTMLButtonElement>('button', {
    name: /엑셀다운로드/,
  });

  expect(excel.disabled).toBe(false);
  expect(screen.getByRole('button', { name: /바코드 인쇄/ })).toBeTruthy();
});

describe('인쇄대기', () => {
  const list = jest.mocked(labelQueueClient.list);
  const add = jest.mocked(labelQueueClient.add);
  const queueLine = (id: string) => ({
    id,
    skuId: 'sku-1',
    skuCode: '11734',
    barcode: null,
    productName: '케이스 땅콩 브러쉬',
    optionName: '필튜브',
    supplierName: null,
    received: false,
    copies: 1,
    deleted: false,
    createdAt: '2026-12-21T00:00:00.000Z',
  });
  const openAdd = async () => {
    open();
    await screen.findByText('필튜브');
    await press('케이스 땅콩 브러쉬 인쇄대기에 추가');

    return screen.findByRole('dialog', { name: '인쇄대기에 추가' });
  };
  const copiesOf = (dialog: HTMLElement, name: string) =>
    within(dialog).getByLabelText<HTMLInputElement>(`${name} 매수`);
  const typeCopies = async (
    dialog: HTMLElement,
    name: string,
    value: string
  ) => {
    const input = copiesOf(dialog, name);

    await userEvent.clear(input);
    await userEvent.type(input, value);
  };

  it('툴바 버튼이 읽는 중, 줄 수, 못 불러옴을 보여 준다', async () => {
    list.mockReturnValue(new Promise(() => {}));
    open();
    expect(
      (await screen.findByRole('button', { name: '인쇄대기 목록' })).textContent
    ).toBe('인쇄대기 목록');
    cleanup();

    list.mockResolvedValue([queueLine('q-1'), queueLine('q-2')]);
    open();
    expect(
      await screen.findByRole('button', { name: '인쇄대기 목록 2' })
    ).toBeTruthy();
    cleanup();

    list.mockRejectedValue(new Error('down'));
    open();
    expect(
      await screen.findByRole('button', { name: '인쇄대기 목록 (못 불러옴)' })
    ).toBeTruthy();
  });

  const OPENED_AT = '/inventory/label-queue';
  const blank = ['', 'labelQueueWindow', expect.stringContaining('width=')];
  const reload = [
    OPENED_AT,
    'labelQueueWindow',
    expect.stringContaining('width='),
  ];
  const popupAt = (path: string) => {
    window.history.replaceState(null, '', `${path}?warehouseId=${W2}`);

    return jest.spyOn(window, 'open').mockReturnValue(window);
  };

  it('누르면 인쇄대기 목록을 이름 고정 새 창으로 열고, 이미 열려 있으면 앞으로만 가져온다', async () => {
    open();
    await screen.findByRole('button', { name: '인쇄대기 목록 0' });

    const focus = jest.spyOn(window, 'focus').mockImplementation(() => {});
    const popup = popupAt('/inventory/status');

    await press(/인쇄대기 목록/);

    expect(popup.mock.calls).toEqual([blank, reload]);
    expect(focus).toHaveBeenCalledTimes(1);

    popup.mockClear();
    popupAt(OPENED_AT);
    await press(/인쇄대기 목록/);

    expect(popup.mock.calls).toEqual([blank]);
    expect(focus).toHaveBeenCalledTimes(2);
  });

  const ASK =
    '인쇄대기 창을 새로 불러올까요? 그 창에서 저장 중인 매수가 있으면 끝난 뒤 눌러 주세요';
  const addOnce = async (answer: () => void) => {
    answer();
    const dialog = await openAdd();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));

    if (screen.queryByRole('dialog')) {
      await within(dialog).findByRole('alert');
      await userEvent.click(
        within(dialog).getByRole('button', { name: '닫기' })
      );
    }

    return jest.spyOn(window, 'focus').mockImplementation(() => {});
  };

  it.each([
    ['넣은 뒤', () => add.mockResolvedValue({ added: 2 })],
    ['결과를 모른 뒤', () => add.mockRejectedValue(new Error('Network Error'))],
  ])(
    '%s 이미 열린 창은 물어본 뒤 새로 불러오고, 그다음은 앞으로만 가져온다',
    async (_name, answer) => {
      await addOnce(answer);

      const popup = popupAt(OPENED_AT);

      await press(/인쇄대기 목록/);

      const ask = await screen.findByRole('dialog');

      expect(ask.textContent).toContain(ASK);
      expect(popup.mock.calls).toEqual([blank]);

      await userEvent.click(
        within(ask).getByRole('button', { name: '새로 불러오기' })
      );
      expect(popup.mock.calls).toEqual([blank, reload]);
      expect(screen.queryByRole('dialog')).toBeNull();

      popup.mockClear();
      await press(/인쇄대기 목록/);
      expect(popup.mock.calls).toEqual([blank]);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  );

  it('그대로 보기는 앞으로만 가져오고 다음에 다시 묻는다', async () => {
    const focus = await addOnce(() => add.mockResolvedValue({ added: 2 }));
    const popup = popupAt(OPENED_AT);

    await press(/인쇄대기 목록/);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '그대로 보기',
      })
    );

    expect(popup.mock.calls).toEqual([blank]);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    await press(/인쇄대기 목록/);
    expect((await screen.findByRole('dialog')).textContent).toContain(ASK);
  });

  it('넣은 뒤라도 열린 창이 없으면 묻지 않고 열고, 그다음은 앞으로만 가져온다', async () => {
    await addOnce(() => add.mockResolvedValue({ added: 2 }));

    const popup = popupAt('/inventory/status');

    await press(/인쇄대기 목록/);
    expect(popup.mock.calls).toEqual([blank, reload]);
    expect(screen.queryByRole('dialog')).toBeNull();

    popup.mockClear();
    popupAt(OPENED_AT);
    await press(/인쇄대기 목록/);
    expect(popup.mock.calls).toEqual([blank]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('팝업이 막히면 우리말로 알린다', async () => {
    jest.spyOn(window, 'open').mockReturnValue(null);
    open();
    await screen.findByText('필튜브');
    await press(/인쇄대기 목록/);

    expect(toast.error).toHaveBeenCalledWith(
      '팝업이 막혀 인쇄대기 목록을 열지 못했어요. 브라우저에서 팝업을 허용해 주세요'
    );
  });

  it('권한이 없으면 목록 버튼을 그리지 않고 추가 버튼을 끈다', async () => {
    mockAllowed = false;
    open();
    await screen.findByText('필튜브');

    expect(screen.queryByRole('button', { name: /인쇄대기 목록/ })).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: '케이스 땅콩 브러쉬 인쇄대기에 추가',
      }).disabled
    ).toBe(true);
    expect(list).not.toHaveBeenCalled();
  });

  it('고른 옵션이 없으면 그 상품의 옵션 전부, 있으면 고른 옵션만 넣는다', async () => {
    const dialog = await openAdd();

    expect(within(dialog).getByText('필튜브')).toBeTruthy();
    expect(within(dialog).getByText('속눈썹튜브')).toBeTruthy();
    expect(within(dialog).getAllByText('11734')).toHaveLength(2);
    expect(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: '닫기' }));

    await userEvent.click(box('속눈썹튜브 선택'));
    await press('케이스 땅콩 브러쉬 인쇄대기에 추가');

    const picked = await screen.findByRole('dialog', {
      name: '인쇄대기에 추가',
    });

    expect(within(picked).queryByText('필튜브')).toBeNull();
    expect(within(picked).getByText('속눈썹튜브')).toBeTruthy();
    expect(
      within(picked).getByRole('button', { name: '1줄 추가' })
    ).toBeTruthy();
  });

  it('전체적용한 매수로 한 번에 보내고 토스트를 띄운 뒤 재고 목록은 다시 읽지 않는다', async () => {
    add.mockResolvedValue({ added: 2 });
    const dialog = await openAdd();
    const loads = load.mock.calls.length;
    const all = within(dialog).getByLabelText<HTMLInputElement>('전체 매수');

    await userEvent.clear(all);
    await userEvent.type(all, '3a');
    expect(all.value).toBe('3');
    await userEvent.click(
      within(dialog).getByRole('button', { name: '전체적용' })
    );
    expect(copiesOf(dialog, '필튜브').value).toBe('3');
    expect(copiesOf(dialog, '속눈썹튜브').value).toBe('3');
    await typeCopies(dialog, '속눈썹튜브', '5');
    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('인쇄대기에 2줄을 넣었어요')
    );
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith([
      { skuId: 'sku-1', copies: 3, received: false },
      { skuId: 'sku-2', copies: 5, received: false },
    ]);
    expect(
      screen.queryByRole('dialog', { name: '인쇄대기에 추가' })
    ).toBeNull();
    expect(load.mock.calls.length).toBe(loads);
  });

  it.each([
    ['0', '매수는 1~200장으로 넣어 주세요'],
    ['201', '매수는 1~200장으로 넣어 주세요'],
    ['', '매수는 1~200장으로 넣어 주세요'],
    ['8801234567890', '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요'],
  ])('매수 %p 는 보내지 않고 알린다', async (value, text) => {
    const dialog = await openAdd();

    await userEvent.clear(copiesOf(dialog, '필튜브'));

    if (value) await userEvent.type(copiesOf(dialog, '필튜브'), value);

    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );

    expect(within(dialog).getByRole('alert').textContent).toBe(text);
    expect(add).not.toHaveBeenCalled();
  });

  it('거절되면 서버가 준 이유를 창에 남긴다', async () => {
    add.mockRejectedValue(
      new CustomError({ message: '없는 SKU 입니다: sku-2', statusCode: 400 })
    );
    const dialog = await openAdd();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      '없는 SKU 입니다: sku-2'
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['끊김', new Error('Network Error')],
    ['408', new CustomError({ message: 'timeout', statusCode: 408 })],
    [
      '코드 없는 409',
      new CustomError({ message: 'Conflict', statusCode: 409 }),
    ],
    [
      '처리 중 409',
      new CustomError({
        message: 'in progress',
        statusCode: 409,
        response: { code: 'OPERATION_IN_PROGRESS' },
      }),
    ],
    [
      '503',
      new CustomError({ message: 'Service Unavailable', statusCode: 503 }),
    ],
  ])(
    '응답을 모르면(%s) 넣었다고 하지 않고 목록을 확인하라고 한다',
    async (_name, err) => {
      add.mockRejectedValue(err);
      const dialog = await openAdd();

      await userEvent.click(
        within(dialog).getByRole('button', { name: '2줄 추가' })
      );

      expect((await within(dialog).findByRole('alert')).textContent).toBe(
        '인쇄대기에 들어갔는지 확인하지 못했어요. 다시 넣기 전에 인쇄대기 목록을 확인해 주세요'
      );
      expect(toast.success).not.toHaveBeenCalled();
    }
  );

  it('보내는 중에는 버튼을 꺼 두 번 나가지 않는다', async () => {
    add.mockReturnValue(new Promise(() => {}));
    const dialog = await openAdd();
    const send = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '2줄 추가',
    });

    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => expect(send.disabled).toBe(true));
    fireEvent.click(send);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('결과 모름 경고는 표 밖의 버튼 바로 위에 둔다', async () => {
    add.mockRejectedValue(new Error('Network Error'));
    const dialog = await openAdd();
    const send = within(dialog).getByRole('button', { name: '2줄 추가' });

    await userEvent.click(send);

    const alert = await within(dialog).findByRole('alert');

    expect(alert.closest('table')).toBeNull();
    expect(alert.parentElement?.contains(send)).toBe(true);
    expect(alert.className).toContain('max-h-');
    expect(alert.className).toContain('overflow-y-auto');
  });

  it.each([
    [
      '403',
      new CustomError({ message: 'Permission required', statusCode: 403 }),
      '인쇄대기에 넣을 권한이 없어요. 관리자에게 권한을 받아 주세요',
    ],
    [
      '영어 거절',
      new CustomError({
        message: 'items must be an array',
        statusCode: 400,
      }),
      '요청을 처리하지 못했어요. 화면을 새로고침한 뒤 다시 시도해 주세요.',
    ],
  ])(
    '거절 이유가 우리말이 아니면(%s) 우리말로 바꿔 보인다',
    async (_name, err, text) => {
      add.mockRejectedValue(err);
      const dialog = await openAdd();

      await userEvent.click(
        within(dialog).getByRole('button', { name: '2줄 추가' })
      );

      expect((await within(dialog).findByRole('alert')).textContent).toBe(text);
    }
  );

  it('오프라인이면 보내지 않고 알리며 창을 잠그지 않는다', async () => {
    const dialog = await openAdd();

    act(() => onlineManager.setOnline(false));
    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );

    expect(within(dialog).getByRole('alert').textContent).toBe(
      '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 잠시 뒤 다시 시도해 주세요.'
    );
    expect(add).not.toHaveBeenCalled();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: '닫기' })
        .disabled
    ).toBe(false);
  });

  it('창을 연 뒤 권한이 사라지면 추가 버튼을 숨기거나, 누르더라도 보내지 않는다', async () => {
    const dialog = await openAdd();

    mockHeld = [];
    await typeCopies(dialog, '필튜브', '2');
    await userEvent.click(
      within(dialog).getByRole('button', { name: '2줄 추가' })
    );

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      '권한이 바뀌어 저장하지 않았어요'
    );
    expect(add).not.toHaveBeenCalled();

    mockAllowed = false;
    await typeCopies(dialog, '필튜브', '3');

    expect(
      within(dialog).queryByRole('button', { name: '2줄 추가' })
    ).toBeNull();
  });
});

it('원가 권한이 없으면 응답에 원가가 있어도 합계금액을 그리지 않는다', async () => {
  load.mockResolvedValue(stockPage([two], { total: 1, totalCostAmount: 5000 }));
  open();
  await screen.findByText('필튜브');
  expect(screen.getByText(/합계금액/)).toBeTruthy();
  cleanup();

  mockAllowed = false;
  open();
  await screen.findByText('필튜브');
  expect(screen.queryByText(/합계금액/)).toBeNull();
});

describe('선택된 상품·옵션 설정', () => {
  const members = jest.mocked(skuGroupsClient.getSkuGroupMembers);
  const update = jest.mocked(skusClient.updateSku);
  const put = jest.mocked(matchingClient.updateVariantStockPolicy);
  const move = jest.mocked(movementClient.moveImmediately);
  const removeSku = jest.mocked(skusClient.deleteSku);
  const removeGroup = jest.mocked(skuGroupsClient.deleteEmptySkuGroup);
  const trigger = (menu: string) =>
    screen.getByRole<HTMLButtonElement>('button', {
      name: new RegExp(`선택된 ${menu} 설정`),
    });
  const choose = async (menu: '상품' | '옵션', item: string) => {
    await userEvent.click(trigger(menu));
    await userEvent.click(screen.getByRole('menuitem', { name: item }));
  };
  const start = async (...names: string[]) => {
    const view = open();
    await screen.findByText('필튜브');
    await waitFor(() => expect(client.isFetching()).toBe(0));

    for (const name of names) await userEvent.click(box(`${name} 선택`));

    load.mockClear();

    return view;
  };
  const readOnce = async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(load).toHaveBeenCalledTimes(1);
  };

  beforeEach(() => {
    update.mockReset().mockResolvedValue(skuDetail());
    put.mockReset();
    move.mockReset();
    removeSku.mockReset();
    removeGroup.mockReset();
  });

  it('고른 옵션의 재고연동만 바꾸고 결과 창 없이 알리며 목록을 한 번 읽는다', async () => {
    await start('속눈썹튜브');
    await choose('옵션', '재고연동미사용');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '옵션 1개의 재고연동을 바꿨어요'
      )
    );
    expect(update.mock.calls).toEqual([['sku-2', { stockType: 'infinite' }]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await readOnce();
  });

  it('재고연동을 하나라도 못 바꾸면 결과 창에 이유를 보인다', async () => {
    update.mockRejectedValueOnce(
      new CustomError({ message: 'SKU not found', statusCode: 404 })
    );
    await start('필튜브', '속눈썹튜브');
    await choose('옵션', '재고연동사용');

    await screen.findByRole('dialog', { name: '재고연동사용' });
    expect(screen.getByText('1개 완료')).toBeTruthy();
    expect(
      screen.getByText(/케이스 땅콩 브러쉬 · 필튜브 · 지워진 옵션이에요/)
    ).toBeTruthy();
    await readOnce();
  });

  it('재고연동을 바꾸는 동안 줄과 메뉴를 잠그고 화면을 떠나면 남은 옵션은 보내지 않는다', async () => {
    let finish = () => {};
    update.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve(skuDetail())))
    );
    const { unmount } = await start('필튜브', '속눈썹튜브');
    await choose('옵션', '재고연동미사용');
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    expect(trigger('상품').disabled).toBe(true);
    expect(trigger('옵션').disabled).toBe(true);
    expect(
      screen.getByRole('button', { name: '케이스 땅콩 브러쉬 조정' })
    ).toHaveProperty('disabled', true);

    unmount();
    await act(async () => finish());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['저장', '입고예정일을 저장했어요'],
    ['날짜 지우기', '입고예정일을 지웠어요'],
  ])('입고예정일을 %s 하면 알리고 목록을 한 번 읽는다', async (name, text) => {
    load.mockResolvedValue(
      stockPage([group({ skus: [sku({ variantIds: ['v1', 'v2'] })] })])
    );
    await start('필튜브');
    await choose('상품', '입고예정일 설정');
    fireEvent.change(await screen.findByLabelText('입고예정일'), {
      target: { value: '2026-12-30' },
    });
    await press(name);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(text));
    expect(put.mock.calls.map(([id]) => id)).toEqual(['v1', 'v2']);
    expect(screen.queryByRole('dialog')).toBeNull();
    await readOnce();
  });

  it('상품위치변경은 화면에 가려진 옵션까지 한 번에 옮기고 목록을 한 번 읽는다', async () => {
    load.mockResolvedValue(stockPage([group({ skus: [sku()] })]));
    jest
      .mocked(stocksClient.getSkuWarehouseStock)
      .mockImplementation(async (id) => ({
        summary: null,
        details: [
          {
            locationId: `loc-${id}`,
            locationCode: id,
            locationName: null,
            stockState: 'ON_HAND',
            quantity: 2,
          },
        ],
      }));
    jest.mocked(locationsClient.list).mockResolvedValue({
      items: [locationRow('l-new', 'D-01')],
      total: 1,
      page: 1,
      limit: 100,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });
    await start('필튜브');
    await choose('상품', '상품위치변경');
    await screen.findByRole('dialog', { name: '상품위치변경' });
    await screen.findByText('sku-2 현재 2개');
    await userEvent.type(field('새 위치'), 'D-01');
    await press('변경하기');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('옵션 2개의 위치를 바꿨어요')
    );
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.calls[0][0]).toMatchObject({
      warehouseId: W2,
      lines: [{ skuId: 'sku-1' }, { skuId: 'sku-2' }],
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    await readOnce();
  });

  it('상품의 옵션을 못 읽으면 창을 열지 않고 알린다', async () => {
    members.mockRejectedValueOnce(new Error('끊김'));
    await start('필튜브');
    await choose('상품', '상품위치변경');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('끊김'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('옵션을 읽는 사이 창고를 바꾸면 창을 열지 않는다', async () => {
    const found = await members('g-1');
    let finish = () => {};
    members.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve(found)))
    );
    await start('필튜브');
    await choose('상품', '상품위치변경');
    await userEvent.selectOptions(field('창고'), W3);
    await waitFor(() => expect(lastQuery()?.warehouseId).toBe(W3));
    await act(async () => finish());

    await waitFor(() => expect(trigger('상품').disabled).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('옵션을 읽는 사이 창고를 바꿨다 돌아와도 창을 열지 않는다', async () => {
    const found = await members('g-1');
    let finish = () => {};
    members.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve(found)))
    );
    await start('필튜브');
    await choose('상품', '상품위치변경');

    for (const id of [W3, W2]) {
      await userEvent.selectOptions(field('창고'), id);
      await waitFor(() => expect(window.location.search).toContain(id));
    }

    await act(async () => finish());
    await waitFor(() => expect(trigger('상품').disabled).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('그 사이 옵션이 다른 상품에 들어가 겹치면 창을 열지 않고 목록을 다시 읽는다', async () => {
    load.mockResolvedValue(
      stockPage([
        group({ skus: [sku({ skuId: 'sku-2', skuName: '속눈썹튜브' })] }),
        group({ groupId: null, groupName: '낱개 상품', skus: [sku()] }),
      ])
    );
    await start('속눈썹튜브', '필튜브');
    await choose('상품', '상품위치변경');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요'
      )
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    await readOnce();
  });

  it('옵션삭제는 고른 옵션만 지우고 결과 창 없이 알리며 목록을 한 번 읽는다', async () => {
    await start('속눈썹튜브');
    await choose('옵션', '옵션삭제');

    await screen.findByText('옵션 1개를 지울까요?');
    expect(removeSku).not.toHaveBeenCalled();
    await press('지우기');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('옵션 1개를 지웠어요')
    );
    expect(removeSku.mock.calls).toEqual([['sku-2']]);
    expect(removeGroup).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    await readOnce();
  });

  it('상품 삭제는 화면에 가려진 옵션까지 세어 묻고 지운다', async () => {
    load.mockResolvedValue(stockPage([group({ skus: [sku()] })]));
    members.mockResolvedValue({
      groupId: 'g-1',
      groupName: '케이스 땅콩 브러쉬',
      totalMembers: 3,
      members: ['sku-1', 'sku-2', 'sku-3'].map((id) => ({
        id,
        name: id,
        code: id,
      })),
    });
    await start('필튜브');
    await choose('상품', '상품 삭제');

    await screen.findByText('상품 1개(옵션 3개)를 지울까요?');
    expect(removeSku).not.toHaveBeenCalled();
    await press('지우기');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '상품 1개(옵션 3개)를 지웠어요'
      )
    );
    expect(removeSku.mock.calls).toEqual([['sku-1'], ['sku-2'], ['sku-3']]);
    expect(removeGroup.mock.calls).toEqual([['g-1']]);
    await readOnce();
  });

  it('옵션을 못 지우면 결과 창에 우리말 이유를 보이고 상품은 남긴다', async () => {
    const message = 'Cannot delete SKU sku-1: Has active stock of 3 units.';
    removeSku.mockRejectedValueOnce(
      new CustomError({
        message,
        statusCode: 409,
        response: { code: 'CONFLICT', message },
      })
    );
    await start('필튜브');
    await choose('상품', '상품 삭제');
    await screen.findByText('상품 1개(옵션 2개)를 지울까요?');
    await press('지우기');

    expect(
      await screen.findByText(
        '케이스 땅콩 브러쉬 · 필튜브 · 재고가 남아 있어요'
      )
    ).toBeTruthy();
    expect(screen.getByText('1개 완료')).toBeTruthy();
    expect(removeGroup).not.toHaveBeenCalled();
    await readOnce();
  });

  it('상품의 옵션을 못 읽으면 확인 창을 띄우지 않고 우리말로 알린다', async () => {
    const message = 'SKU group g-1 not found';
    members.mockRejectedValueOnce(
      new CustomError({
        message,
        statusCode: 404,
        response: { code: 'NOT_FOUND', message },
      })
    );
    await start('필튜브');
    await choose('상품', '상품 삭제');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요'
      )
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(removeSku).not.toHaveBeenCalled();
    await readOnce();
  });

  it.each(['상품위치변경', '상품 삭제'])(
    '고른 옵션이 그 사이 상품에서 빠졌으면 %s 창을 열지 않고 목록을 다시 읽는다',
    async (item) => {
      members.mockResolvedValueOnce({
        groupId: 'g-1',
        groupName: '케이스 땅콩 브러쉬',
        totalMembers: 1,
        members: [{ id: 'sku-2', name: '속눈썹튜브', code: 'C-2' }],
      });
      await start('필튜브');
      await choose('상품', item);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          '그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요'
        )
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      await readOnce();
    }
  );

  it('지우기를 누른 뒤 상품 구성이 바뀐 것을 알면 창을 닫고 목록을 한 번 읽는다', async () => {
    await start('필튜브');
    await choose('상품', '상품 삭제');
    await screen.findByText('상품 1개(옵션 2개)를 지울까요?');
    members.mockResolvedValueOnce({
      groupId: 'g-1',
      groupName: '케이스 땅콩 브러쉬',
      totalMembers: 1,
      members: [{ id: 'sku-1', name: '필튜브', code: 'C-1' }],
    });
    await press('지우기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(removeSku).not.toHaveBeenCalled();
    await readOnce();
  });

  it('확인 창을 읽는 동안 목록이 바뀌어도 연 때의 옵션만 지운다', async () => {
    await start('필튜브', '속눈썹튜브');
    await choose('옵션', '옵션삭제');
    await screen.findByText('옵션 2개를 지울까요?');

    load.mockResolvedValue(
      stockPage([
        group({ skus: [sku({ skuId: 'sku-9', skuName: '새 옵션' })] }),
      ])
    );
    await act(() => client.invalidateQueries({ queryKey: ['stocks'] }));
    await screen.findByText('새 옵션');
    expect(screen.getByText('옵션 2개를 지울까요?')).toBeTruthy();
    await press('지우기');

    await waitFor(() => expect(removeSku).toHaveBeenCalledTimes(2));
    expect(removeSku.mock.calls).toEqual([['sku-1'], ['sku-2']]);
  });

  it('저장 뒤 쪽이 당겨져도 결과 창은 남는다', async () => {
    let total = 25;
    load.mockImplementation(async (query) =>
      stockPage(query?.page === 2 && total === 20 ? [] : [two], { total })
    );
    update.mockImplementationOnce(async () => {
      total = 20;

      throw new CustomError({ message: 'SKU not found', statusCode: 404 });
    });
    open(`?warehouseId=${W2}&page=2`);
    await screen.findByText('필튜브');
    await userEvent.click(box('필튜브 선택'));
    await choose('옵션', '재고연동사용');

    await waitFor(() => expect(lastQuery()?.page).toBe(1));
    await screen.findByText('필튜브');
    expect(screen.getByRole('dialog', { name: '재고연동사용' })).toBeTruthy();
    expect(screen.getByText(/지워진 옵션이에요/)).toBeTruthy();
  });

  it('목록을 다시 읽는 중이거나 읽지 못하면 메뉴가 꺼진다', async () => {
    await start('필튜브');
    let fail = () => {};
    load.mockReturnValueOnce(
      new Promise(
        (_resolve, reject) => (fail = () => reject(new Error('끊김')))
      )
    );
    await press('검색');
    expect(trigger('상품').disabled).toBe(true);
    expect(trigger('옵션').disabled).toBe(true);

    await act(async () => fail());
    await screen.findByRole('alert');
    expect(trigger('상품').disabled).toBe(true);
    expect(trigger('옵션').disabled).toBe(true);
  });
});
