import { describe, it, expect, vi, afterEach } from 'vitest';

const platformMock = vi.hoisted(() => ({ value: 'windows' }));
vi.mock('@tauri-apps/plugin-os', () => ({
  platform: () => platformMock.value,
}));
vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRouter,
  createRootRoute,
  createRoute,
  createMemoryHistory,
  RouterProvider,
  Outlet,
} from '@tanstack/react-router';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider, useWarehouse } from '../../app/warehouse-context';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';
import { ApiError } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import { ScanProvider } from '../../core/hardware/scan/ScanProvider';
import { InventoryLookupScreen } from './InventoryLookupScreen';

afterEach(() => {
  platformMock.value = 'windows';
});

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const ITEMS = [
  {
    id: 'sku-1',
    code: 'CT-001',
    name: '코튼셔츠',
    optionKey: 'M / 흰색',
    currentStock: 15,
    safetyStock: 0,
    imageFileIds: ['file-1'],
  },
  {
    id: 'sku-2',
    code: 'CT-002',
    name: '린넨셔츠',
    optionKey: null,
    currentStock: 0,
    safetyStock: 0,
  },
];

const TABLE: Record<string, unknown> = {
  '/inventory/skus/sku-1': {
    id: 'sku-1',
    code: 'CT-001',
    name: '코튼셔츠',
    optionKey: 'M / 흰색',
    safetyStock: 0,
    barcodes: [{ id: 'b-1', barcode: '8801234567890', isPrimary: true }],
    imageFileIds: ['file-1'],
  },
  '/inventory/skus/sku-1/stock-summary': {
    skuId: 'sku-1',
    skuName: '코튼셔츠',
    skuCode: 'CT-001',
    totalRealQuantity: 15,
    totalReservedQuantity: 3,
    totalAvailableQuantity: 12,
    warehouseStocks: [
      {
        warehouseId: 'w-1',
        warehouseName: '본창고',
        realQuantity: 15,
        reservedQuantity: 3,
        availableQuantity: 12,
      },
    ],
  },
  '/inventory/stocks/sku/sku-1/warehouse/w-1': {
    summary: {
      currentQuantity: 15,
      availableQuantity: 12,
      reservedQuantity: 3,
    },
    details: [
      {
        locationId: 'l-1',
        locationCode: 'A-01-02',
        stockState: 'ON_HAND',
        quantity: 12,
      },
      {
        locationId: 'l-2',
        locationCode: 'zone-inbound-default',
        locationName: '입고 기본존',
        stockState: 'ON_HAND',
        quantity: 3,
      },
      {
        locationId: 'l-1',
        locationCode: 'A-01-02',
        stockState: 'DEFECTIVE',
        quantity: 2,
      },
    ],
  },
  '/locations/warehouses/w-1?isSystem=true&limit=100': {
    items: [
      {
        id: 'l-2',
        code: 'zone-inbound-default',
        displayName: '입고 기본존',
        systemRole: 'inbound_default',
      },
      {
        id: 'l-9',
        code: 'zone-return-default',
        displayName: '반품 기본존',
        systemRole: 'return_default',
      },
    ],
    total: 2,
  },
};

const HISTORY = [
  {
    id: 'e-1',
    transitionType: 'RECEIVE',
    fromWarehouseId: null,
    fromLocationId: null,
    fromState: null,
    toWarehouseId: 'w-1',
    toLocationId: 'l-2',
    toState: 'ON_HAND',
    quantity: 15,
    occurredAt: '2026-11-20T01:00:00.000Z',
  },
  {
    id: 'e-2',
    transitionType: 'MOVE',
    fromWarehouseId: 'w-1',
    fromLocationId: 'l-2',
    fromState: 'ON_HAND',
    toWarehouseId: 'w-1',
    toLocationId: 'l-1',
    toState: 'ON_HAND',
    quantity: 12,
    occurredAt: '2026-11-21T01:00:00.000Z',
  },
  {
    id: 'e-3',
    transitionType: 'ADJUST_DOWN',
    fromWarehouseId: 'w-1',
    fromLocationId: 'l-1',
    fromState: 'ON_HAND',
    toWarehouseId: null,
    toLocationId: null,
    toState: null,
    quantity: 1,
    occurredAt: '2026-11-22T01:00:00.000Z',
  },
];

const HISTORY_PATH = '/inventory/stocks/history?skuId=sku-1&warehouseId=w-1';

const SYSTEM_PATH = '/locations/warehouses/w-1?isSystem=true&limit=100';
const STOCK_PATH = '/inventory/stocks/sku/sku-1/warehouse/w-1';

function clientFor(
  items: unknown[] = ITEMS,
  history: () => Promise<unknown> = async () => HISTORY,
  systemLocations: () => Promise<unknown> = async () => TABLE[SYSTEM_PATH],
  waitingOrders: (path: string) => Promise<unknown> = async () => ({
    items: [],
  }),
  warehouseStock: () => Promise<unknown> = async () => TABLE[STOCK_PATH]
): ApiClient {
  return {
    request: (async (opts: { path: string }) => {
      if (opts.path.startsWith('/inventory/skus?barcode=')) return [];
      if (opts.path === HISTORY_PATH) return history();
      if (opts.path === SYSTEM_PATH) return systemLocations();
      if (opts.path === STOCK_PATH) return warehouseStock();
      if (opts.path.startsWith('/waiting-orders?'))
        return waitingOrders(opts.path);
      if (opts.path === '/inventory/stocks/sku/sku-2/warehouse/w-1')
        return {
          summary: {
            currentQuantity: 0,
            availableQuantity: 0,
            reservedQuantity: 0,
          },
          details: [],
        };
      if (opts.path === '/inventory/stocks/sku/sku-1/warehouse/w-2')
        return { summary: {}, details: [] };
      if (opts.path === '/locations/warehouses/w-2?isSystem=true&limit=100')
        return { items: [] };
      if (opts.path.startsWith('/inventory/skus/search/advanced'))
        return { items, total: items.length };
      if (!(opts.path in TABLE)) throw new Error(`GET ${opts.path} → 404`);

      return TABLE[opts.path];
    }) as unknown as ApiClient['request'],
  };
}

function TestWarehouseSwitch() {
  const { setWarehouse } = useWarehouse();

  return (
    <button onClick={() => setWarehouse({ id: 'w-2', name: '보조창고' })}>
      테스트 창고 전환
    </button>
  );
}

function renderLookup(client: ApiClient, withWarehouseSwitch = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const prefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '본창고' }),
  });
  const rootRoute = createRootRoute({ component: Outlet });
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <InventoryLookupScreen />,
  });
  const adjust = createRoute({
    getParentRoute: () => rootRoute,
    path: '/inventory/$sku/adjust',
    component: () => <div>조정화면</div>,
  });
  const putaway = createRoute({
    getParentRoute: () => rootRoute,
    path: '/putaway',
    component: () => <div>적치 대기 화면</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, adjust, putaway]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrap = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <ApiClientProvider client={client}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>
              {withWarehouseSwitch && <TestWarehouseSwitch />}
              {children}
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  return render(<RouterProvider router={router as never} />, { wrapper: wrap });
}

async function searchFor(term: string) {
  const user = userEvent.setup();
  await user.type(
    await screen.findByRole('textbox', { name: '상품명 · 코드 · 바코드 검색' }),
    term
  );
  await user.click(screen.getByRole('button', { name: '검색' }));

  return user;
}

describe('InventoryLookupScreen 목록과 상세 카드', () => {
  it('제목과 상품 카드의 결과 수·사진·옵션·코드를 보인다', async () => {
    renderLookup(clientFor());
    expect(
      await screen.findByRole('heading', { name: '재고 조회' })
    ).toBeInTheDocument();
    await searchFor('셔츠');

    const list = await screen.findByRole('region', { name: '상품 목록' });
    expect(await within(list).findByText('2개 결과')).toBeInTheDocument();
    const card = within(list).getByLabelText('코튼셔츠');
    expect(within(card).getByText('M / 흰색')).toBeInTheDocument();
    expect(within(card).getByText('CT-001')).toBeInTheDocument();
    expect(card.querySelector('img')).not.toBeNull();
    expect(await within(card).findByLabelText('현재고')).toHaveTextContent(
      '15'
    );
    expect(within(card).getByLabelText('출고 예약')).toHaveTextContent('3');
    expect(within(card).getByLabelText('가용')).toHaveTextContent('12');
    expect(await within(card).findByLabelText('적치 대기')).toHaveTextContent(
      '3'
    );
    expect(within(card).getByText('A-01-02')).toBeInTheDocument();
    const second = within(list).getByLabelText('린넨셔츠');
    expect(await within(second).findByLabelText('현재고')).toHaveTextContent(
      '0'
    );
    expect(within(second).queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(card).getByRole('button', { name: '코튼셔츠 재고 상세' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('complementary', { name: '상품 재고' })
    ).not.toBeInTheDocument();
  });

  it('카드에서 라벨 출력을 누르면 그 상품의 라벨 패널이 열린다', async () => {
    renderLookup(clientFor());
    const user = await searchFor('셔츠');
    const card = (
      await screen.findByRole('region', { name: '상품 목록' })
    ).querySelector<HTMLElement>('[aria-label="코튼셔츠"]')!;
    await user.click(within(card).getByRole('button', { name: '라벨 출력' }));
    expect(
      await within(card).findByRole('region', { name: '라벨 출력' })
    ).toBeInTheDocument();
  });

  it('카드의 재고를 못 불러오면 수량을 단정하지 않고 다시 확인하게 한다', async () => {
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        async () => TABLE[SYSTEM_PATH],
        async () => ({ items: [] }),
        async () => {
          throw new ApiError('boom', 500);
        }
      )
    );
    await searchFor('셔츠');
    const card = await within(
      await screen.findByRole('region', { name: '상품 목록' })
    ).findByLabelText('코튼셔츠');
    expect(
      await within(card).findByText(/재고를 불러오지 못했어요/)
    ).toBeInTheDocument();
    expect(within(card).getByLabelText('적치 대기')).toHaveTextContent('-');
    expect(within(card).getByLabelText('현재고')).toHaveTextContent('-');
  });

  it('카드의 상세를 누르면 상품 재고 카드에 전체·가용·예약 수량과 위치별 재고를 보인다', async () => {
    renderLookup(clientFor());
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(
      await within(card).findByRole('heading', { name: '코튼셔츠' })
    ).toBeInTheDocument();
    expect(within(card).getByText('M / 흰색')).toBeInTheDocument();
    expect(within(card).getByText('CT-001')).toBeInTheDocument();
    expect(card.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('file-1')
    );
    expect(await within(card).findByTestId('stock-real')).toHaveTextContent(
      '15'
    );
    expect(within(card).getByTestId('stock-available')).toHaveTextContent('12');
    expect(within(card).getByTestId('stock-reserved')).toHaveTextContent('3');
    expect(within(card).getByText('현재고')).toBeInTheDocument();
    expect(within(card).getByText('가용')).toBeInTheDocument();
    expect(within(card).getByText('출고 예약')).toBeInTheDocument();
    expect(await within(card).findByTestId('stock-pending')).toHaveTextContent(
      '3'
    );
    expect(
      await within(card).findByText('2개 위치 · 합계 17개')
    ).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: '재고 이동' })).toHaveAttribute(
      'href',
      '/movement'
    );
    expect(
      within(card).getByRole('heading', { name: '위치별 재고' })
    ).toBeInTheDocument();
    expect(await within(card).findAllByText('A-01-02')).toHaveLength(2);
    expect(within(card).getByText('12개')).toBeInTheDocument();
    expect(within(card).getByText('입고 기본존')).toBeInTheDocument();
    expect(within(card).getByText('3개')).toBeInTheDocument();
    const inbound = within(card).getByText('입고 기본존').closest('li')!;
    expect(await within(inbound).findByText('적치 대기')).toBeInTheDocument();
    const shelf = within(card).getByText('12개').closest('li')!;
    expect(within(shelf).getByText('보관 위치')).toBeInTheDocument();
    const defective = within(card).getByText('2개').closest('li')!;
    expect(within(defective).getByText('보관 위치 · 불량')).toBeInTheDocument();
    expect(
      within(card).queryByText(/ON_HAND|DEFECTIVE/)
    ).not.toBeInTheDocument();
    expect(
      await within(card).findByText('기다리는 주문이 없어요.')
    ).toBeInTheDocument();
    expect(
      within(card).queryByText(/아래 수불 이력 버튼을 열어/)
    ).not.toBeInTheDocument();
  });

  it('창고 재고를 못 불러오면 적치 대기를 0 으로 단정하지 않는다', async () => {
    renderLookup(
      clientFor(
        ITEMS,
        undefined,
        undefined,
        undefined,
        async () => {
          throw new Error('boom');
        }
      )
    );
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );
    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(await within(card).findByTestId('stock-pending')).toHaveTextContent(
      '-'
    );
  });

  it('선택 SKU의 대기 주문만 표시하고 입고 기본존 ON_HAND 재고에서 적치로 이어진다', async () => {
    const reads: string[] = [];
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        async () => TABLE[SYSTEM_PATH],
        async (path) => {
          reads.push(path);
          return {
            items: [
              { skuId: 'sku-1', orders: 2, qty: 3 },
              { skuId: 'sku-2', orders: 9, qty: 9 },
            ],
          };
        }
      )
    );

    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(
      await within(card).findByText('기다리는 주문 2건 · 3개')
    ).toBeInTheDocument();
    expect(
      within(card).queryByText('기다리는 주문 9건 · 9개')
    ).not.toBeInTheDocument();
    expect(
      await within(card).findByRole('link', {
        name: '입고 기본존 재고를 적치 대기에서 확인',
      })
    ).toHaveAttribute('href', '/putaway?skuId=sku-1');
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain('warehouseId=w-1&skuIds=sku-1');
  });

  it('대기 주문이 있어도 기본존에 ON_HAND 재고가 없으면 적치 링크를 숨긴다', async () => {
    const stock = {
      summary: {},
      details: [
        {
          locationId: 'l-1',
          locationCode: 'A-01-02',
          stockState: 'ON_HAND',
          quantity: 12,
        },
        {
          locationId: 'l-2',
          locationCode: 'zone-inbound-default',
          stockState: 'DEFECTIVE',
          quantity: 3,
        },
      ],
    };
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        async () => TABLE[SYSTEM_PATH],
        async () => ({ items: [{ skuId: 'sku-1', orders: 2, qty: 3 }] }),
        async () => stock
      )
    );

    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(
      await within(card).findByText('기다리는 주문 2건 · 3개')
    ).toBeInTheDocument();
    expect(
      within(card).queryByRole('link', {
        name: '입고 기본존 재고를 적치 대기에서 확인',
      })
    ).not.toBeInTheDocument();
    expect(
      within(card).getByText(/입고·재고 기록을 확인해 주세요/)
    ).toBeInTheDocument();
  });

  it('404 조회 불가와 500 실패를 빈 주문으로 오해하지 않고 적치 링크는 재고로 판정한다', async () => {
    for (const status of [404, 500]) {
      const view = renderLookup(
        clientFor(
          ITEMS,
          async () => HISTORY,
          async () => TABLE[SYSTEM_PATH],
          async () => {
            throw new ApiError('unavailable', status);
          }
        )
      );
      const user = await searchFor('셔츠');
      await user.click(
        await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
      );

      const card = await screen.findByRole('complementary', {
        name: '상품 재고',
      });
      expect(
        await within(card).findByText(
          status === 404
            ? '기다리는 주문 조회를 사용할 수 없어요.'
            : '기다리는 주문을 확인하지 못했어요.'
        )
      ).toBeInTheDocument();
      expect(
        within(card).queryByText('기다리는 주문이 없어요.')
      ).not.toBeInTheDocument();
      expect(
        within(card).queryByText(/기다리는 주문 \d+건/)
      ).not.toBeInTheDocument();
      expect(
        within(card).getByText(
          '아래 수불 이력 버튼을 열어 입고·이동 기록을 확인해 주세요.'
        )
      ).toBeInTheDocument();
      expect(
        await within(card).findByRole('link', {
          name: '입고 기본존 재고를 적치 대기에서 확인',
        })
      ).toHaveAttribute('href', '/putaway?skuId=sku-1');
      await user.click(within(card).getByRole('button', { name: '수불 이력' }));
      expect(
        await within(card).findByRole('region', { name: '수불 이력' })
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '‹ 목록으로' }));
      view.unmount();
    }
  });

  it('창고를 바꾸는 동안 이전 창고의 주문 수치와 적치 링크를 숨긴다', async () => {
    let resolveWaiting: ((value: unknown) => void) | undefined;
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        async () => TABLE[SYSTEM_PATH],
        async (path) =>
          path.includes('warehouseId=w-1')
            ? { items: [{ skuId: 'sku-1', orders: 2, qty: 3 }] }
            : new Promise((resolve) => {
                resolveWaiting = resolve;
              })
      ),
      true
    );

    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );
    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(
      await within(card).findByText('기다리는 주문 2건 · 3개')
    ).toBeInTheDocument();
    expect(
      await within(card).findByRole('link', {
        name: '입고 기본존 재고를 적치 대기에서 확인',
      })
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '테스트 창고 전환' }));
    await waitFor(() => expect(resolveWaiting).toBeDefined());
    expect(
      within(card).queryByText('기다리는 주문 2건 · 3개')
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole('link', {
        name: '입고 기본존 재고를 적치 대기에서 확인',
      })
    ).not.toBeInTheDocument();
  });

  it('검색 결과가 없으면 일치하는 상품이 없다고 알린다', async () => {
    renderLookup(clientFor([]));
    await searchFor('없는상품');

    const list = await screen.findByRole('region', { name: '상품 목록' });
    expect(
      await within(list).findByText('일치하는 상품이 없어요.')
    ).toBeInTheDocument();
    expect(within(list).getByText('0개 결과')).toBeInTheDocument();
  });

  it('스테이션에서 고른 상품의 SKU 라벨로 라벨 패널을 열고 재고 조정으로 들어간다', async () => {
    renderLookup(clientFor());
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    expect(
      within(card).queryByRole('region', { name: '라벨 출력' })
    ).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'SKU 라벨' }));
    expect(
      await within(card).findByRole('region', { name: '라벨 출력' })
    ).toBeInTheDocument();

    const skuLabel = within(card).getByRole('button', { name: 'SKU 라벨' });
    expect(skuLabel).toHaveAttribute('aria-expanded', 'true');
    await user.click(skuLabel);
    expect(
      within(card).queryByRole('region', { name: '라벨 출력' })
    ).not.toBeInTheDocument();
    await user.click(skuLabel);
    expect(
      await within(card).findByRole('region', { name: '라벨 출력' })
    ).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: '재고 조정' }));
    expect(await screen.findByText('조정화면')).toBeInTheDocument();
  });

  it('핸드헬드에는 라벨 버튼이 없다', async () => {
    platformMock.value = 'android';
    renderLookup(clientFor());
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    await within(card).findByTestId('stock-real');
    expect(
      screen.queryByRole('button', { name: '라벨 출력' })
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole('button', { name: 'SKU 라벨' })
    ).not.toBeInTheDocument();
    expect(
      within(card).getByRole('button', { name: '재고 조정' })
    ).toBeInTheDocument();
  });

  it('수불 이력을 누르면 고른 상품의 이 창고 이력을 최근 것부터 한국어 구분·위치·수량으로 보인다', async () => {
    renderLookup(clientFor());
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    await within(card).findAllByText('A-01-02');
    const toggle = within(card).getByRole('button', { name: '수불 이력' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    const panel = await within(card).findByRole('region', {
      name: '수불 이력',
    });
    const rows = await within(panel).findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('재고 조정 감소');
    expect(rows[0]).toHaveTextContent('A-01-02');
    expect(rows[0]).toHaveTextContent('-1');
    expect(rows[1]).toHaveTextContent('이동');
    expect(rows[1]).toHaveTextContent('입고 기본존 → A-01-02');
    expect(rows[1]).toHaveTextContent('12');
    expect(rows[1]).not.toHaveTextContent('+12');
    expect(rows[2]).toHaveTextContent('입고');
    expect(rows[2]).toHaveTextContent('+15');
    expect(within(rows[2]).getByText(/11/).tagName).toBe('TIME');
    expect(
      within(panel).queryByText(/RECEIVE|MOVE|ADJUST_DOWN/)
    ).not.toBeInTheDocument();

    await user.click(toggle);
    expect(
      within(card).queryByRole('region', { name: '수불 이력' })
    ).not.toBeInTheDocument();
  });

  it('수불 이력이 비면 없다고 알리고, 못 불러오면 다시 확인할 수 있다', async () => {
    let down = true;
    renderLookup(
      clientFor(ITEMS, async () => {
        if (down) throw new Error(`GET ${HISTORY_PATH} → 500`);

        return [];
      })
    );
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );
    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    await user.click(within(card).getByRole('button', { name: '수불 이력' }));

    const panel = await within(card).findByRole('region', {
      name: '수불 이력',
    });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      '수불 이력을 불러오지 못했어요.'
    );
    down = false;
    await user.click(within(panel).getByRole('button', { name: '다시 확인' }));
    expect(
      await within(panel).findByText('이 창고의 수불 이력이 없어요.')
    ).toBeInTheDocument();
  });

  it('시스템 위치를 불러오는 동안에는 적치 대기·보관 위치를 단정하지 않는다', async () => {
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        () => new Promise(() => {})
      )
    );
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    await within(card).findByText('3개');
    expect(
      within(card).queryByText(/보관 위치|적치 대기/)
    ).not.toBeInTheDocument();
    const defective = within(card).getByText('2개').closest('li')!;
    expect(within(defective).getByText('불량')).toBeInTheDocument();
  });

  it('시스템 위치를 못 불러오면 위치 구분 없이 알리고 다시 확인하면 구분을 보인다', async () => {
    let down = true;
    renderLookup(
      clientFor(
        ITEMS,
        async () => HISTORY,
        async () => {
          if (down) throw new Error(`GET ${SYSTEM_PATH} → 500`);

          return TABLE[SYSTEM_PATH];
        }
      )
    );
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    const alert = await within(card).findByRole('alert');
    expect(alert).toHaveTextContent('적치 대기 위치를 확인하지 못했어요.');
    await within(card).findByText('3개');
    for (const row of within(card).getAllByRole('listitem')) {
      expect(row).not.toHaveTextContent(/보관 위치|적치 대기/);
    }

    down = false;
    await user.click(within(alert).getByRole('button', { name: '다시 확인' }));
    const inbound = within(card).getByText('입고 기본존').closest('li')!;
    expect(await within(inbound).findByText('적치 대기')).toBeInTheDocument();
    expect(within(card).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('수불 이력을 다시 열면 이력을 새로 불러온다', async () => {
    let history: unknown[] = [HISTORY[0]];
    renderLookup(clientFor(ITEMS, async () => history));
    const user = await searchFor('셔츠');
    await user.click(
      await screen.findByRole('button', { name: '코튼셔츠 재고 상세' })
    );

    const card = await screen.findByRole('complementary', {
      name: '상품 재고',
    });
    const toggle = within(card).getByRole('button', { name: '수불 이력' });
    await user.click(toggle);
    let panel = await within(card).findByRole('region', { name: '수불 이력' });
    expect(await within(panel).findAllByRole('listitem')).toHaveLength(1);

    await user.click(toggle);
    history = HISTORY;
    await user.click(toggle);
    panel = await within(card).findByRole('region', { name: '수불 이력' });
    await waitFor(() =>
      expect(within(panel).getAllByRole('listitem')).toHaveLength(3)
    );
  });
});
