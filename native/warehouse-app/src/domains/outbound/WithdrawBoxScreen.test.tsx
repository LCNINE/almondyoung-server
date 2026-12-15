import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider } from '../../app/warehouse-context';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import {
  createMemoryPrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import {
  ApiError,
  ConflictError,
  type ApiClient,
} from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import type { ShipmentByWaybill } from './types';
import { WithdrawBoxScreen } from './WithdrawBoxScreen';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const shipment: ShipmentByWaybill = {
  shipmentId: 's-1',
  trackingNo: 'T-1',
  carrier: 'HANJIN',
  waybillStatus: 'registered',
  shipmentStatus: 'planned',
  batchId: 'b-1',
  workItemId: 'wi-1',
  workItemStatus: 'withdrawing',
  recipientMasked: '홍길**',
  lines: [
    {
      shipmentLineId: 'l',
      skuId: 's',
      skuCode: 'C',
      skuName: '볼펜',
      barcodes: ['880'],
      qty: 1,
      pickedQty: 1,
      inspectedQty: 0,
    },
  ],
  labelState: 'withdrawing',
  labelChanges: [],
  labelIssue: null,
  exitTo: 'draft',
  removals: [
    {
      shipmentLineId: 'l',
      skuId: 's',
      skuCode: 'C',
      skuName: '볼펜',
      sourceLocationId: 'loc',
      locationCode: 'A-01',
      boxQty: 1,
      cartQty: 0,
    },
  ],
};

function ScanButton({ code }: { code: string }) {
  const bus = useScanBus();
  return (
    <button
      type="button"
      onClick={() => bus.emit({ code, source: 'hid', at: Date.now() })}
    >
      스캔:{code}
    </button>
  );
}

function warehousePrefs(): DevicePrefs {
  const prefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'wh', name: '창고' }),
  });
  return prefs;
}

function mount(opts: {
  prefs: DevicePrefs;
  request: (o: Parameters<ApiClient['request']>[0]) => Promise<unknown>;
  shipment?: ShipmentByWaybill | null;
}) {
  const shown = opts.shipment === undefined ? shipment : opts.shipment;
  const client: ApiClient = {
    request: vi.fn().mockImplementation(opts.request),
  };
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const screenRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <>
        <ScanButton code="880" />
        <ScanButton code="RB-9" />
        <WithdrawBoxScreen shipmentId="s-1" shipment={shown} />
      </>
    ),
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: () => <p>설정</p>,
  });
  const outboundRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/outbound',
    component: () => <p>출고</p>,
  });
  const returnsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/returns/putaway',
    component: () => <p>되돌림 적치 화면</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      screenRoute,
      settingsRoute,
      outboundRoute,
      returnsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <WarehouseProvider>
        <QueryClientProvider client={new QueryClient()}>
          <ApiClientProvider client={client}>
            <ScanProvider>{children}</ScanProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </WarehouseProvider>
    </SessionProvider>
  );
  render(<RouterProvider router={router} />, { wrapper });
  return { user: userEvent.setup() };
}

describe('WithdrawBoxScreen', () => {
  it('바구니 설정 없이 상품을 빼고 바코드는 표시하지 않는다', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        return {
          removedQty: 1,
          exited: false,
          exitTo: 'draft',
          removals: shipment.removals,
        };
      },
    });

    await screen.findByText('[A-01] 볼펜');
    expect(screen.queryByText(/바구니:/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: '설정 열기' })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual(
      expect.objectContaining({ body: { barcode: '880', quantity: 1 } })
    );
  });

  it('다 빼면 꺼낸 상품을 되돌림 적치로 이어 가게 하고 주문이 어디로 가는지 알린다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async () => ({
        removedQty: 1,
        exited: true,
        exitTo: 'draft',
        removals: [],
      }),
    });

    await screen.findByText('[A-01] 볼펜');
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(
      await screen.findByText(/관리자가 «출고 준비»에서 다시 준비해요/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '되돌림 적치' }));
    expect(await screen.findByText('되돌림 적치 화면')).toBeInTheDocument();
  });

  it('취소되어 빠진 상자는 주문 전체 취소로 단정하지 않는다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async () => ({
        removedQty: 1,
        exited: true,
        exitTo: 'canceled',
        removals: [],
      }),
    });

    await screen.findByText('[A-01] 볼펜');
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(
      await screen.findByText(/이 상자는 취소되어 다시 보내지 않아요/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/주문 전체 취소·환불과 다른 상자의 출고 상태는/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/다시 준비해요/)).toBeNull();
  });

  it('송장 정보를 잃은 채로는 스캔을 보내지 않는다', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      shipment: null,
      request: async (o) => {
        calls.push(o);
        return {};
      },
    });
    expect(
      await screen.findByText(
        '송장 정보를 잃었어요. 송장을 다시 스캔해 주세요.'
      )
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(calls).toEqual([]);
    expect(screen.getByText('출고작업으로')).toBeInTheDocument();
  });

  it('확정 거절이면 문구를 보이고 줄은 그대로다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async () => {
        throw new ConflictError('m', 'REMOVAL_NOT_PENDING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이 상품은 이 상자에서 뺄 게 없어요.'
    );
    expect(screen.getByText('[A-01] 볼펜')).toBeInTheDocument();
  });

  it('다른 사람이 먼저 뺀 상품이면 그렇다고 알리고 남은 줄로 고친다', async () => {
    const eraser = {
      ...shipment.removals[0],
      shipmentLineId: 'l-2',
      skuId: 's-2',
      skuName: '지우개',
      locationCode: 'A-02',
    };
    const { user } = mount({
      prefs: warehousePrefs(),
      shipment: { ...shipment, removals: [shipment.removals[0], eraser] },
      request: async (o) => {
        if (o.path.startsWith('/shipments/by-waybill'))
          return { ...shipment, removals: [eraser] };
        throw new ConflictError('m', 'REMOVAL_NOT_PENDING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.'
    );
    expect(screen.queryByText('[A-01] 볼펜')).not.toBeInTheDocument();
    expect(screen.getByText('[A-02] 지우개')).toBeInTheDocument();
  });

  it('다른 사람이 상자를 다 뺐으면 찍은 상품을 바구니에 넣지 말라고 알린다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        if (o.path.startsWith('/shipments/by-waybill'))
          return { ...shipment, labelState: 'withdrawn', removals: [] };
        throw new ConflictError('m', 'SHIPMENT_NOT_WITHDRAWING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '다른 사람이 이 상자를 이미 다 뺐어요. 이 상품은 바구니에 넣지 마세요.'
    );
  });

  it('409 가 아닌 거절이면 다시 읽지 않고 원래 안내', async () => {
    const paths: string[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        paths.push(o.path);
        if (o.path.startsWith('/shipments/by-waybill'))
          return { ...shipment, labelState: 'withdrawn', removals: [] };
        throw new ApiError('m', 503, 'REMOVAL_NOT_PENDING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    await screen.findAllByText(/처리됐는지/);
    expect(screen.queryByText(/다른 사람이/)).toBeNull();
    expect(paths.some((path) => path.startsWith('/shipments/by-waybill'))).toBe(
      false
    );
  });

  it('다른 사람이 다 뺀 뒤 찍은 상품은 서버로 보내지 않는다', async () => {
    const posts: string[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        if (o.path.startsWith('/shipments/by-waybill'))
          return { ...shipment, labelState: 'withdrawn', removals: [] };
        posts.push(o.path);
        throw new ConflictError('m', 'SHIPMENT_NOT_WITHDRAWING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    await screen.findByText(/다른 사람이 이 상자를 이미 다 뺐어요/);
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it('이 상자에 없는 상품이면 다시 읽어도 원래 안내를 그대로 보인다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        if (o.path.startsWith('/shipments/by-waybill')) return shipment;
        throw new ConflictError('m', 'REMOVAL_NOT_PENDING');
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이 상품은 이 상자에서 뺄 게 없어요.'
    );
  });

  it('일부만 뺀 응답이면 줄을 응답대로 고치고 계속 받는다', async () => {
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async () => ({
        removedQty: 1,
        exited: false,
        exitTo: 'draft',
        removals: [
          { ...shipment.removals[0], skuName: '지우개', boxQty: 3, cartQty: 0 },
        ],
      }),
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByText('[A-01] 지우개')).toBeInTheDocument();
    expect(screen.queryByText('[A-01] 볼펜')).not.toBeInTheDocument();
    expect(screen.getByText('3개')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('바구니 바코드를 찍으면 보내지 않고 안내한다', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        return {};
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:RB-9' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '바구니 바코드예요'
    );
    expect(calls).toEqual([]);
  });

  it('카트 몫만 남았으면 상자 스캔을 받지 않고 분류대로 안내한다', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      shipment: {
        ...shipment,
        removals: [{ ...shipment.removals[0], boxQty: 0, cartQty: 2 }],
      },
      request: async (o) => {
        calls.push(o);
        return {};
      },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('분류대');
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(calls).toEqual([]);
  });

  it('결과를 모르는 실패 뒤에는 새 스캔을 받지 않고, 처리 내역 확인이 같은 키로 다시 보낸다', async () => {
    const calls: Array<Parameters<ApiClient['request']>[0]> = [];
    let fail = true;
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        if (fail) {
          fail = false;
          throw new Error('network');
        }
        return {
          removedQty: 1,
          exited: false,
          exitTo: 'draft',
          removals: shipment.removals,
        };
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '같은 상품을 다시 찍지 말고'
    );
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(calls).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '처리 내역 확인' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '처리 내역 확인' })
      ).not.toBeInTheDocument()
    );
    // 거절된 스캔이 큐에 쌓였다가 재시도 뒤에 흘러나오지 않았음을 확인한다.
    expect(calls).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].idempotencyKey).not.toBe(calls[0].idempotencyKey);
  });

  it('뺄 상품을 [로케이션] 상품명으로 보이고, 스캔하면 바구니로 빼고, 마지막이면 «송장은 버려 주세요»', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        return { removedQty: 1, exited: true, exitTo: 'draft', removals: [] };
      },
    });
    expect(await screen.findByText('[A-01] 볼펜')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '다 뺐어요. 이 상자의 송장은 버려 주세요.'
    );
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: '/shipments/s-1/return-bin-removals',
        body: { barcode: '880', quantity: 1 },
      }),
    ]);
  });

  it('다 뺀 뒤의 스캔은 보내지 않고 바구니에 넣지 말라고 알린다', async () => {
    const calls: unknown[] = [];
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        return { removedQty: 1, exited: true, exitTo: 'draft', removals: [] };
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    await screen.findByText('다 뺐어요. 이 상자의 송장은 버려 주세요.');
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이미 다 뺀 상자예요'
    );
    expect(calls).toHaveLength(1);
  });

  it('상자를 내보낸 스캔 뒤에 줄 서 있던 스캔도 보내지 않고 바구니에 넣지 말라고 알린다', async () => {
    const calls: unknown[] = [];
    let release!: () => void;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { user } = mount({
      prefs: warehousePrefs(),
      request: async (o) => {
        calls.push(o);
        await first;
        return { removedQty: 1, exited: true, exitTo: 'draft', removals: [] };
      },
    });
    await user.click(await screen.findByRole('button', { name: '스캔:880' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    // 첫 요청이 아직 돌아오지 않은 동안 한 번 더 — 이 스캔은 큐에서 첫 스캔 뒤에 선다.
    await user.click(screen.getByRole('button', { name: '스캔:880' }));
    release();
    await screen.findByText('다 뺐어요. 이 상자의 송장은 버려 주세요.');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이미 다 뺀 상자예요 — 이 상품은 바구니에 넣지 마세요.'
    );
    expect(calls).toHaveLength(1);
  });
});
