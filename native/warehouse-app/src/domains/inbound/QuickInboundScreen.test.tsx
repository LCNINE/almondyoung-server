import {
  createTestWorkRuntime,
  TestWorkProvider,
  receiptFixture,
} from './__fixtures__/workRuntime';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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
import { WarehouseProvider } from '../../app/warehouse-context';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import {
  ApiError,
  ConflictError,
  NetworkError,
  type ApiClient,
} from '../../core/data/httpClient';
import { OPERATION_ABANDONED_MESSAGE } from '../../core/data/errorMessage';
import type { Session } from '../../core/auth/session';
import type { WorkPermissions } from '../../core/operations/OperationContext';
import { QuickInboundScreen } from './QuickInboundScreen';
import { scanHid } from '../../core/hardware/scan/__fixtures__/hid';
import { playInboundSaved, playInboundSaveFailed } from './saveFeedback';

vi.mock('./saveFeedback', () => ({
  playInboundSaved: vi.fn(),
  playInboundSaveFailed: vi.fn(),
  primeInboundSaveSound: vi.fn(),
}));

it('간편입고 재개에서 숫자패드 → HID 위치 스캔 → 명시적 적치로 이어진다', async () => {
  const calls: Call[] = [];
  await renderScreen(calls, {});
  const open = await screen.findByRole('button', { name: '적치' });
  await waitFor(() => expect(open).toBeEnabled());
  await userEvent.click(open);
  const dialog = await screen.findByRole('dialog', { name: '적치' });
  const keypad = within(dialog).getByRole('button', { name: '지우기' });
  await userEvent.click(keypad);
  scanHid(keypad, 'B-05-03');
  const submit = within(dialog).getByRole('button', { name: '적치' });
  await waitFor(() => expect(submit).toBeEnabled());
  expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  expect(
    calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
  ).toHaveLength(0);
  await userEvent.click(submit);
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(await screen.findByText(/잔여 18개 · 2개 적치됨/)).toBeInTheDocument();
  expect(calls.filter((c) => c.method === 'POST')).toEqual([
    expect.objectContaining({
      path: '/inbound/putaway',
      body: expect.objectContaining({ quantity: 2 }),
    }),
  ]);
});

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const BOX_SKU = [
  {
    id: 's1',
    code: 'CT-001',
    name: '코튼셔츠',
    currentStock: 0,
    safetyStock: 0,
    barcodes: [
      { id: 'b1', barcode: '8801', isPrimary: true, packingUnit: null },
      { id: 'b2', barcode: '8802', isPrimary: false, packingUnit: 20 },
    ],
  },
];

const SECOND_SKU = [
  {
    id: 's2',
    code: 'PT-002',
    name: '면바지',
    currentStock: 0,
    safetyStock: 0,
    barcodes: [
      { id: 'b3', barcode: '7701', isPrimary: true, packingUnit: null },
    ],
  },
];

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

/** ScanEvent 는 at 이 필수다. */
function ScanButton({ code }: { code: string }) {
  const bus = useScanBus();
  return (
    <button
      type="button"
      onClick={() => bus.emit({ code, source: 'hid', at: 1 })}
    >
      스캔:{code}
    </button>
  );
}

async function renderScreen(
  calls: Call[],
  restored?: Partial<ReturnType<typeof receiptFixture>> & {
    groupName?: string;
  },
  withNeighbor = false,
  hold?: {
    check?: Promise<void>;
    draft?: Promise<void>;
    draftLoadFails?: { now: boolean };
    serverDown?: { now: boolean };
    simpleFails?: boolean;
    abandonFirst?: { now: boolean };
    savedScans?: string[];
    waiting?: Array<{ skuId: string; orders: number; qty: number }>;
    ready?: unknown[];
    /** ln-1 이 저장된 회차에서 빠졌다. 줄 상태 조회의 답을 정한다 */
    left?: () => unknown;
    permissions?: WorkPermissions;
  }
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let current = receiptFixture({
    source: 'direct',
    lineId: 'ln-1',
    quantity: 20,
    pendingQty: 20,
    ...restored,
  });
  const neighbor = receiptFixture({
    source: 'direct',
    lineId: 'valid-neighbor',
    skuName: '정상 이웃 상품',
    quantity: 4,
    pendingQty: 4,
  });
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.includes('/inbound/lines/valid-neighbor/')) return neighbor;
      if (o.path.startsWith('/inbound/lines/'))
        return hold?.left ? hold.left() : current;
      if (o.path.startsWith('/inbound/receipts?'))
        return {
          serverTime: new Date().toISOString(),
          total: 1,
          items: [
            {
              id: 'r-1',
              warehouseId: 'w-1',
              method: 'simple',
              occurredAt: new Date().toISOString(),
              status: current.receiptStatus,
              totalQuantity: current.quantity,
              lines: [
                ...(hold?.left ? [] : [{ ...current, id: current.lineId }]),
                ...(withNeighbor ? [{ ...neighbor, id: neighbor.lineId }] : []),
              ],
            },
          ],
        };
      if (o.path.startsWith('/waiting-orders?'))
        return { items: [...(hold?.waiting ?? [])] };
      if (o.path.startsWith('/ready-shipments?'))
        return { items: hold?.ready ?? [], waitingOnOtherSkus: 0 };
      if (o.path.startsWith('/inventory/skus/search/advanced?'))
        return { items: BOX_SKU, total: 1 };
      if (o.path.startsWith('/inventory/skus?barcode=880')) return BOX_SKU;
      if (o.path.startsWith('/inventory/skus?barcode=7701')) return SECOND_SKU;
      if (o.path.startsWith('/inventory/skus?barcode=')) return [];
      if (o.path === '/inbound/simple') {
        if (hold?.simpleFails) throw new ApiError('권한이 없어요', 403);
        if (hold?.abandonFirst?.now) {
          hold.abandonFirst.now = false;
          throw new ConflictError(
            '관리자가 버린 작업이에요.',
            'OPERATION_ABANDONED'
          );
        }

        return {
          id: 'r-1',
          lines: [{ id: 'ln-1', skuId: 's1', quantity: 20 }],
        };
      }
      if (o.path === '/inbound/putaway') {
        const qty = (o.body as { quantity: number }).quantity;
        current = {
          ...current,
          pendingQty: current.pendingQty - qty,
          putawayFromOriginQty: current.putawayFromOriginQty + qty,
          canCancel: false,
          cancelBlockReason: 'ALREADY_PUTAWAY',
          canPutaway: current.pendingQty > qty,
          putawayBlockReason:
            current.pendingQty > qty ? null : 'NOTHING_PENDING',
        };
        return { success: true };
      }
      if (o.path.startsWith('/locations/warehouses/')) {
        // 검색어가 한글이면 URLSearchParams 가 percent-encode 한다 — 디코드해서 비교한다.
        const path = decodeURIComponent(o.path);
        if (path.includes('B-05')) {
          return {
            items: [
              {
                id: 'l-dst',
                code: 'B-05-03',
                displayName: 'B-05-03',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 1,
          };
        }
        return { items: [], total: 0 };
      }
      throw new Error(`GET ${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client, undefined, hold?.permissions);
  // 화면이 저장된 작업·이전 입고 결과를 읽는 동안을 붙잡는다 — 그 사이 받은 스캔을 본다.
  if (hold?.check) {
    const get = runtime.store.get.bind(runtime.store);
    const gate = hold.check;
    runtime.store.get = async (id) => {
      await gate;
      return get(id);
    };
  }
  if (restored)
    await runtime.store.draft('fixture:draft:quick-inbound:w-1', () => ({
      receiptId: 'r-1',
      cart: [],
      staged: [
        {
          lineId: current.lineId,
          skuId: current.skuId,
          skuCode: current.skuCode,
          skuName: current.skuName,
          quantity: current.quantity,
          putawayDoneQty: 0,
        },
        ...(withNeighbor
          ? [
              {
                lineId: neighbor.lineId,
                skuId: neighbor.skuId,
                skuCode: neighbor.skuCode,
                skuName: neighbor.skuName,
                quantity: neighbor.quantity,
                putawayDoneQty: 0,
              },
            ]
          : []),
      ],
      seen: [],
      key: 'restored-receipt',
    }));
  if (hold?.draft) {
    const draft = runtime.store.draft.bind(runtime.store);
    const gate = hold.draft;
    runtime.store.draft = (async (id: string, update?: never) => {
      if (id.includes(':draft:') && !update) await gate;
      return draft(id, update);
    }) as typeof runtime.store.draft;
  }
  if (hold?.savedScans)
    await runtime.store.draft('fixture:scan:quick-inbound:w-1', () =>
      hold.savedScans!.map((code) => ({ id: crypto.randomUUID(), data: code }))
    );
  if (hold?.serverDown) {
    const down = hold.serverDown;
    const getScope = runtime.getScope;
    runtime.getScope = async () => {
      if (down.now) throw new Error('연결 끊김');
      return getScope();
    };
  }
  if (hold?.draftLoadFails) {
    const draft = runtime.store.draft.bind(runtime.store);
    const fails = hold.draftLoadFails;
    runtime.store.draft = (async (id: string, update?: never) => {
      if (fails.now && !update) throw new Error('연결 끊김');
      return draft(id, update);
    }) as typeof runtime.store.draft;
  }
  const prefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '한국창고' }),
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <>
        <ScanButton code="8801" />
        <ScanButton code="8802" />
        <ScanButton code="7701" />
        {/* 미등록 바코드 — 등록 후 재스캔이 가드를 뚫는지 확인하는 테스트 전용 */}
        <ScanButton code="9999" />
        <QuickInboundScreen />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <TestWorkProvider runtime={runtime}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>{children}</ScanProvider>
          </WarehouseProvider>
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  render(<RouterProvider router={router} />, { wrapper });
  if (hold) return runtime;
  await waitFor(() =>
    expect(document.querySelector('[aria-busy]')).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );
  return runtime;
}

const READY_BOX = {
  shipmentId: 'sh-1',
  status: 'planned',
  orderNos: ['A-1001'],
  recipientMasked: '김*영',
  skuCount: 1,
  totalQty: 2,
  readiness: 'putaway_required',
};

describe('QuickInboundScreen', () => {
  beforeEach(() => {
    vi.mocked(playInboundSaved).mockClear();
    vi.mocked(playInboundSaveFailed).mockClear();
  });

  it('등록에 성공하면 토스트를 보이고 완료음을 한 번 낸다', async () => {
    const user = userEvent.setup();
    await renderScreen([]);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));

    expect(await screen.findByText('입고 완료')).toBeInTheDocument();
    expect(playInboundSaved).toHaveBeenCalledTimes(1);
    expect(playInboundSaveFailed).not.toHaveBeenCalled();
  });

  it('등록한 입고의 상품 이름을 기기 작업 기록에 남기고 서버 본문에는 싣지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    const runtime = await renderScreen(calls);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));
    await screen.findByText('입고 완료');

    const sent = calls.find((c) => c.path === '/inbound/simple');
    expect(JSON.stringify(sent?.body)).not.toContain('코튼셔츠');
    expect(await runtime.store.get(sent!.idempotencyKey!)).toMatchObject({
      summary: '코튼셔츠 ×20',
    });
  });

  it('관리자가 버린 입고는 같은 바구니로 다시 누르면 새 요청으로 등록된다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    await renderScreen(calls, undefined, false, {
      abandonFirst: { now: true },
    });
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));
    await screen.findByText(OPERATION_ABANDONED_MESSAGE);

    // 새 요청 키를 만드는 동안은 꺼져 있다가 다시 켜진다
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /입고하기$/ })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));
    await screen.findByText('입고 완료');
    const keys = calls
      .filter((c) => c.path === '/inbound/simple')
      .map((c) => c.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('등록에 실패하면 오류음을 내고 완료음과 토스트는 없다', async () => {
    const user = userEvent.setup();
    await renderScreen([], undefined, false, { simpleFails: true });
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));

    await waitFor(() => expect(playInboundSaveFailed).toHaveBeenCalledTimes(1));
    expect(playInboundSaved).not.toHaveBeenCalled();
    expect(screen.queryByText('입고 완료')).not.toBeInTheDocument();
  });

  it('미발송 주문 칸을 그 화면의 입고 줄로 보인다', async () => {
    const calls: Call[] = [];
    await renderScreen(calls, { lineId: 'ln-1' }, false, {
      ready: [READY_BOX],
    });

    expect(await screen.findByText('미발송 주문')).toBeInTheDocument();
    expect(screen.getByText('적치하면 나갈 수 있어요')).toBeInTheDocument();
    expect(
      calls.some(
        (c) =>
          c.path.startsWith('/ready-shipments?') &&
          c.path.includes('receiptLineIds=ln-1')
      )
    ).toBe(true);
  });

  it('확정 전에는 /ready-shipments 를 부르지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    await renderScreen(calls);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText('코튼셔츠');

    expect(calls.some((c) => c.path.startsWith('/ready-shipments'))).toBe(
      false
    );
  });

  it('스캔하면 카트에 담긴다', async () => {
    const user = userEvent.setup();
    await renderScreen([]);
    // 라우터 초기 매치가 커밋되기 전에 동기 getByRole 로 스캔 버튼을 찾으면
    // 아직 빈 문서라 실패한다 — 헤더 제목으로 초기 렌더 완료를 기다린다.
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));

    expect(await screen.findByText('코튼셔츠')).toBeInTheDocument();
  });

  it('같은 SKU 를 다시 스캔하면 포장단위만큼 더한다', async () => {
    const user = userEvent.setup();
    await renderScreen([]);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText('코튼셔츠');
    // 박스 바코드(20개입)를 찍으면 1 → 21
    await user.click(screen.getByRole('button', { name: '스캔:8802' }));

    await waitFor(() =>
      expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('21')
    );
  });

  it('방금 찍은 상품 줄에 더한 수량을 표시하고 총 수량으로 입고 버튼을 부른다', async () => {
    const user = userEvent.setup();
    await renderScreen([]);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: '스캔:7701' }));

    const cart = await screen.findByRole('complementary', {
      name: '담은 상품',
    });
    await waitFor(() =>
      expect(within(cart).getAllByRole('listitem')).toHaveLength(2)
    );
    await waitFor(() =>
      expect(within(cart).getAllByRole('listitem')[0]).toHaveTextContent(
        '방금 찍음 +1'
      )
    );
    expect(within(cart).getAllByText(/방금 찍음/)).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2개 입고하기' })).toBeEnabled()
    );
  });

  it('등록하면 카트가 적치 대기 목록으로 바뀐다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    await renderScreen(calls);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));

    await waitFor(() => {
      const simple = calls.find((c) => c.path === '/inbound/simple');
      expect(simple?.body).toMatchObject({
        warehouseId: 'w-1',
        items: [{ skuId: 's1', quantity: 20 }],
      });
    });
    expect(await screen.findByText('적치 대기')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '적치' })).toBeInTheDocument();
  });

  it('등록한 뒤에는 스캔해도 적치 대기 목록이 바뀌지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    await renderScreen(calls);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));

    await waitFor(() => {
      const simple = calls.find((c) => c.path === '/inbound/simple');
      expect(simple?.body).toMatchObject({
        warehouseId: 'w-1',
        items: [{ skuId: 's1', quantity: 20 }],
      });
    });
    expect(await screen.findByText('적치 대기')).toBeInTheDocument();

    // 등록 직후 스냅샷 — 이 다음의 스캔이 이 상태를 조금이라도 바꾸면 가드가 뚫린 것이다.
    const lookupCallsBefore = calls.filter((c) =>
      c.path.startsWith('/inventory/skus?barcode=')
    ).length;
    const putawayButtonsBefore = screen.getAllByRole('button', {
      name: '적치',
    }).length;

    // 등록 후 재스캔(미등록 바코드). 가드가 없으면 lookup 이 다시 실행되고 응답이 빈 배열이라
    // "등록되지 않은 바코드예요" 알림까지 뜬다 — 가드가 있으면 useScanner 콜백 첫 줄에서
    // 즉시 return 하므로 lookup 자체가 호출되지 않는다.
    await user.click(screen.getByRole('button', { name: '스캔:9999' }));

    // "아무 일도 안 일어난다"는 그 순간의 스냅샷만으로는 증명할 수 없다(비동기 응답이 아직
    // 안 왔을 수도 있음) — waitFor 가 타임아웃까지 계속 폴링하다 실패로 끝나야
    // "결국에도 안 바뀐다"를 확인한 것이다. rejects.toThrow 로 그 타임아웃을 기대한다.
    await expect(
      waitFor(
        () => {
          expect(
            calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
              .length
          ).toBeGreaterThan(lookupCallsBefore);
        },
        { timeout: 300 }
      )
    ).rejects.toThrow();

    // 적치 대기 목록도 그대로다 — 새 행 없음, 기존 행 수량 불변, 미등록 바코드 알림도 없음.
    expect(screen.getByRole('alert')).toHaveTextContent('현재 작업을 마친 뒤');
    expect(screen.getAllByRole('button', { name: '적치' })).toHaveLength(
      putawayButtonsBefore
    );
    expect(screen.getByText('20')).toBeInTheDocument();
  });

  it('적치 대기 행에서 부분 적치를 완료하면 잔여·누계 표시와 완료 배지가 반영된다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    await renderScreen(calls);
    await screen.findByText('간편입고');

    await user.click(screen.getByRole('button', { name: '스캔:8802' }));
    await screen.findByText('코튼셔츠');
    await user.click(screen.getByRole('button', { name: /입고하기$/ }));
    await screen.findByText('적치 대기');

    // 1차 부분 적치: 20개 중 12개.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));
    let sheet = await screen.findByRole('dialog', { name: '적치' });
    await user.type(
      within(sheet).getByLabelText('대상 로케이션 검색'),
      'B-05-03'
    );
    await waitFor(() =>
      expect(within(sheet).getByRole('button', { name: '적치' })).toBeEnabled()
    );
    // 프리필 20 → 지우기·지우기 → 0 → '1' '2' = 12.
    await user.click(within(sheet).getByRole('button', { name: '지우기' }));
    await user.click(within(sheet).getByRole('button', { name: '지우기' }));
    await user.click(within(sheet).getByRole('button', { name: '1' }));
    await user.click(within(sheet).getByRole('button', { name: '2' }));
    await user.click(within(sheet).getByRole('button', { name: '적치' }));
    await waitFor(() => expect(sheet).not.toBeInTheDocument());

    expect(
      await screen.findByText(/잔여 8개 · 12개 적치됨/)
    ).toBeInTheDocument();
    expect(screen.queryByText('완료')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '적치' })).toBeInTheDocument();

    // 재오픈하면 잔여(8)로 다시 프리필된다.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));
    sheet = await screen.findByRole('dialog', { name: '적치' });
    expect(within(sheet).getByText(/잔여 8개/)).toBeInTheDocument();

    // 2차 부분 적치: 남은 8개 중 5개. 누적(17) vs 대입(5)을 가른다 — 완료(20)는
    // 아직 아니므로 완료 배지가 뜨면 안 된다.
    await user.type(
      within(sheet).getByLabelText('대상 로케이션 검색'),
      'B-05-03'
    );
    await waitFor(() =>
      expect(within(sheet).getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(within(sheet).getByRole('button', { name: '지우기' }));
    await user.click(within(sheet).getByRole('button', { name: '지우기' }));
    await user.click(within(sheet).getByRole('button', { name: '5' }));
    await user.click(within(sheet).getByRole('button', { name: '적치' }));
    await waitFor(() => expect(sheet).not.toBeInTheDocument());

    expect(
      await screen.findByText(/잔여 3개 · 17개 적치됨/)
    ).toBeInTheDocument();
    expect(screen.queryByText('완료')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '적치' })).toBeInTheDocument();

    const putawayCalls = calls.filter((c) => c.path === '/inbound/putaway');
    expect(putawayCalls).toHaveLength(2);
    expect(putawayCalls[0].body).toMatchObject({ quantity: 12 });
    expect(putawayCalls[1].body).toMatchObject({ quantity: 5 });
  });

  it('준비 중에 찍은 상품은 준비가 끝나면 담고, 이전 작업을 마치라고 하지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    let release!: () => void;
    await renderScreen(calls, undefined, false, {
      check: new Promise<void>((r) => (release = r)),
    });
    expect(await screen.findByText(/스캔 준비 중이에요/)).toBeInTheDocument();
    // 스캐너 구독은 화면이 그려진 뒤 효과에서 걸린다.
    await act(async () => {});

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));

    expect(
      await screen.findByText(/찍은 상품 1건은 준비가 끝나면 담아요/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/현재 작업을 마친 뒤/)).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
    ).toHaveLength(0);

    release();

    await waitFor(() =>
      expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('1')
    );
    expect(screen.queryByText(/스캔 준비 중이에요/)).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
    ).toHaveLength(1);
  });

  it('준비를 끝내지 못하면 찍은 상품을 담지 않고 상태를 확인한 뒤 다시 찍으라고 한다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    let fail!: (e: Error) => void;
    await renderScreen(calls, undefined, false, {
      check: new Promise<void>((_, r) => (fail = r)),
    });
    await screen.findByText(/스캔 준비 중이에요/);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText(/찍은 상품 1건은 준비가 끝나면 담아요/);

    fail(new Error('저장소를 읽지 못함'));

    expect(
      await screen.findByText(/입고 상태를 확인하지 못했어요/)
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/찍은 상품을 담지 못했어요/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '입고 상태 다시 확인' })
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    expect(
      await screen.findByText('입고 상태를 확인한 뒤 다시 찍어 주세요.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/현재 작업을 마친 뒤/)).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
    ).toHaveLength(0);
    expect(screen.queryByText('코튼셔츠')).not.toBeInTheDocument();
  });

  it('불러온 작업이 이미 등록한 입고면 준비 중에 찍은 상품을 담지 않고 새 입고 뒤 다시 찍으라고 한다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    let release!: () => void;
    await renderScreen(calls, {}, false, {
      draft: new Promise<void>((r) => (release = r)),
    });
    await screen.findByText(/스캔 준비 중이에요/);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText(/찍은 상품 1건은 준비가 끝나면 담아요/);

    release();

    expect(
      await screen.findByText(/이미 등록한 입고라 찍은 상품을 담지 않았어요/)
    ).toBeInTheDocument();
    expect(screen.getByText('적치 대기')).toBeInTheDocument();
    expect(
      calls.filter((c) => c.path.startsWith('/inventory/skus?barcode='))
    ).toHaveLength(0);
  });

  it('저장된 작업을 못 읽으면 준비 중이라고 하지 않고, 다시 확인하면 스캔을 받는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    const fails = { now: true };
    await renderScreen(calls, undefined, false, { draftLoadFails: fails });
    expect(
      await screen.findByText(/입고 상태를 확인하지 못했어요/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/스캔 준비 중이에요/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/상품은 다시 찍지 마세요/)
    ).not.toBeInTheDocument();
    await act(async () => {});

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    expect(
      await screen.findByText('입고 상태를 확인한 뒤 다시 찍어 주세요.')
    ).toBeInTheDocument();

    fails.now = false;
    await user.click(
      screen.getByRole('button', { name: '입고 상태 다시 확인' })
    );
    await waitFor(() =>
      expect(document.querySelector('[aria-busy]')).toHaveAttribute(
        'aria-busy',
        'false'
      )
    );
    expect(
      screen.queryByText(/입고 상태를 확인하지 못했어요/)
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    expect(await screen.findByText('코튼셔츠')).toBeInTheDocument();
  });

  it('서버 연결이 돌아와 작업 잠금이 풀리면 화면 준비도 이어서 다시 한다', async () => {
    const user = userEvent.setup();
    const down = { now: true };
    await renderScreen([], undefined, false, { serverDown: down });
    expect(
      await screen.findByText(/입고 상태를 확인하지 못했어요/)
    ).toBeInTheDocument();
    const recheck = await screen.findByRole('button', {
      name: '다시 연결',
    });

    down.now = false;
    await user.click(recheck);

    await waitFor(() =>
      expect(document.querySelector('[aria-busy]')).toHaveAttribute(
        'aria-busy',
        'false'
      )
    );
    expect(
      screen.queryByText(/입고 상태를 확인하지 못했어요/)
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    expect(await screen.findByText('코튼셔츠')).toBeInTheDocument();
  });

  it('준비 중에 찍어 둔 상품이 있으면 화면을 떠나지 않는다', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    await renderScreen([], undefined, false, {
      check: new Promise<void>((r) => (release = r)),
    });
    await screen.findByText(/스캔 준비 중이에요/);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: '스캔:8801' }));
    await screen.findByText(/찍은 상품 1건은 준비가 끝나면 담아요/);

    await user.click(screen.getByRole('link', { name: '뒤로' }));

    expect(
      screen.getByText(/찍은 상품 1건은 준비가 끝나면 담아요/)
    ).toBeInTheDocument();
    release();
    await waitFor(() =>
      expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('1')
    );
  });

  it('저장해 둔 스캔이 화면 준비보다 먼저 복원돼도 준비가 끝난 뒤 담는다', async () => {
    let release!: () => void;
    await renderScreen([], undefined, false, {
      check: new Promise<void>((r) => (release = r)),
      savedScans: ['8801'],
    });
    await screen.findByText(/스캔 준비 중이에요/);
    await act(async () => {});
    release();

    await waitFor(() =>
      expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('1')
    );
    expect(
      screen.queryByText('상품을 확인하지 못했어요.')
    ).not.toBeInTheDocument();
  });

  it('적치 대기 작업의 상태 확인이 실패하면 실패와 다시 확인을 보여 준다', async () => {
    let fail!: (e: Error) => void;
    await renderScreen([], {}, false, {
      check: new Promise<void>((_, r) => (fail = r)),
    });
    await screen.findByText('적치 대기');
    await screen.findByText(/입고 상태를 확인하고 있어요/);
    fail(new Error('조회 실패'));

    expect(
      await screen.findByText(/입고 상태를 확인하지 못했어요/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '입고 상태 다시 확인' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/입고 상태를 확인하고 있어요/)
    ).not.toBeInTheDocument();
  });

  it('빈 카트로는 등록할 수 없다', async () => {
    await renderScreen([]);
    expect(
      await screen.findByRole('button', { name: /입고하기$/ })
    ).toBeDisabled();
  });
});

it('상품 검색과 키보드 수량 입력만으로 간편입고하고 재선택은 수량을 늘리지 않는다', async () => {
  const calls: Call[] = [];
  await renderScreen(calls);
  await userEvent.type(
    await screen.findByLabelText('상품명·코드 검색'),
    '셔츠{Enter}'
  );
  await userEvent.click(
    await screen.findByRole('button', { name: '코튼셔츠 선택' })
  );
  const quantity = await screen.findByLabelText(/입고 수량 직접 입력/);
  expect(quantity).toHaveFocus();
  await userEvent.clear(quantity);
  expect(screen.getByRole('button', { name: '담기' })).toBeDisabled();
  await userEvent.keyboard('10{Enter}');
  await waitFor(() =>
    expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('10')
  );
  await userEvent.click(screen.getByRole('button', { name: '코튼셔츠 선택' }));
  expect(await screen.findByLabelText(/입고 수량 직접 입력/)).toHaveValue('10');
  await userEvent.click(screen.getByRole('button', { name: '10개 담기' }));
  await userEvent.click(screen.getByRole('button', { name: /입고하기$/ }));
  await waitFor(() =>
    expect(calls.find((c) => c.path === '/inbound/simple')?.body).toMatchObject(
      { items: [{ skuId: 's1', quantity: 10 }] }
    )
  );
});

it('수량 창은 Esc 로 수량을 바꾸지 않고 닫힌다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:8801' }));
  await screen.findByText('코튼셔츠');
  await userEvent.click(screen.getByLabelText('코튼셔츠 수량'));
  expect(await screen.findByLabelText(/입고 수량 직접 입력/)).toHaveFocus();
  await userEvent.keyboard('7{Escape}');
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: '코튼셔츠 입고 수량' })
    ).not.toBeInTheDocument()
  );
  expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('1');
});

it('수량 창이 열린 채 스캐너가 수량칸에 바코드를 치면 수량을 되돌리고 담지 않는다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:8801' }));
  await screen.findByText('코튼셔츠');
  await userEvent.click(screen.getByLabelText('코튼셔츠 수량'));
  const input = await screen.findByLabelText(/입고 수량 직접 입력/);
  await userEvent.clear(input);
  await userEvent.type(input, '5', { delay: 80 });
  await userEvent.keyboard('7701{Enter}');
  expect(input).toHaveValue('5');
  expect(
    await screen.findByText('수량 창을 닫은 뒤 다시 찍어 주세요.')
  ).toBeInTheDocument();
  expect(screen.getByLabelText('코튼셔츠 수량')).toHaveTextContent('1');
});

it('상품을 고른 직후 수정이 열려 있어도 그 줄을 지우면 수정이 닫히고 다른 작업이 풀린다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:7701' }));
  await screen.findByText('면바지');
  await userEvent.type(
    await screen.findByLabelText('상품명·코드 검색'),
    '셔츠{Enter}'
  );
  await userEvent.click(
    await screen.findByRole('button', { name: '코튼셔츠 선택' })
  );
  await screen.findByLabelText(/입고 수량 직접 입력/);

  const trash = screen.getByRole('button', { name: '코튼셔츠 삭제' });
  expect(trash).toBeEnabled();
  await userEvent.click(trash);

  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: '코튼셔츠 삭제' })
    ).not.toBeInTheDocument()
  );
  expect(
    screen.queryByLabelText(/입고 수량 직접 입력/)
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByLabelText('면바지 수량')).toBeEnabled()
  );
  await userEvent.click(screen.getByRole('button', { name: '스캔:7701' }));
  await waitFor(() =>
    expect(screen.getByLabelText('면바지 수량')).toHaveTextContent('2')
  );
});

it('한 줄을 수정하는 중에 다른 줄을 지워도 수정창과 입력한 숫자가 남는다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:8801' }));
  await screen.findByText('코튼셔츠');
  await userEvent.click(screen.getByRole('button', { name: '스캔:7701' }));
  await screen.findByText('면바지');

  await userEvent.click(screen.getByLabelText('코튼셔츠 수량'));
  const input = await screen.findByLabelText(/입고 수량 직접 입력/);
  await userEvent.clear(input);
  await userEvent.type(input, '7');

  const otherQty = screen.getByLabelText('면바지 수량');
  expect(otherQty).toBeDisabled();
  expect(otherQty).toHaveClass('disabled:opacity-40');
  expect(screen.getByRole('button', { name: '면바지 삭제' })).toHaveClass(
    'disabled:opacity-40'
  );

  await userEvent.click(screen.getByRole('button', { name: '면바지 삭제' }));

  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: '면바지 삭제' })
    ).not.toBeInTheDocument()
  );
  expect(screen.getByLabelText(/입고 수량 직접 입력/)).toHaveValue('7');
});

for (const returned of [3, 10]) {
  it(`회송 ${returned}개인 입고는 회송 누계와 서버의 잔여 적치 정책을 따로 표시한다`, async () => {
    await renderScreen([], {
      quantity: 10,
      pendingQty: 10 - returned,
      returnedQty: returned,
      canPutaway: returned < 10,
      putawayBlockReason: returned < 10 ? null : 'NOTHING_PENDING',
      canCancel: false,
      cancelBlockReason: 'RETURN_EXISTS',
    });
    expect(await screen.findByText(`${returned}개 회송됨`)).toBeInTheDocument();
    if (returned < 10) {
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: '적치' }));
      expect(
        await screen.findByRole('dialog', { name: '적치' })
      ).toHaveTextContent('잔여 7개');
    } else
      expect(
        screen.queryByRole('button', { name: '적치' })
      ).not.toBeInTheDocument();
  });
}

it('일부만 취소한 입고는 남은 수량으로 보이고 이어서 적치하거나 취소한다', async () => {
  await renderScreen([], { quantity: 10, canceledQty: 3, pendingQty: 7 });

  expect(await screen.findByText('3개 취소함')).toBeInTheDocument();
  expect(screen.getByText(/1종 7개/)).toBeInTheDocument();
  expect(screen.getByText('7')).toBeInTheDocument();
  expect(screen.queryByText('취소됨')).toBeNull();
  expect(screen.getByRole('button', { name: '적치' })).toBeEnabled();
  expect(
    screen.getByRole('button', { name: '코튼셔츠 잘못 입고 · 취소' })
  ).toBeEnabled();
});

it('일부 취소하고 나머지를 모두 적치한 입고는 완료다', async () => {
  await renderScreen([], {
    quantity: 10,
    canceledQty: 3,
    putawayFromOriginQty: 7,
    pendingQty: 0,
    canPutaway: false,
    putawayBlockReason: 'NOTHING_PENDING',
    canCancel: false,
    cancelBlockReason: 'ALREADY_PUTAWAY',
  });

  expect(await screen.findByText('완료')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /잘못 입고 · 취소/ })).toBeNull();
});

it('취소하고 회송하고 적치해 남은 수량이 없으면 완료다', async () => {
  await renderScreen([], {
    quantity: 10,
    canceledQty: 3,
    returnedQty: 2,
    putawayFromOriginQty: 5,
    pendingQty: 0,
    canPutaway: false,
    putawayBlockReason: 'NOTHING_PENDING',
    canCancel: false,
    cancelBlockReason: 'ALREADY_PUTAWAY',
  });

  expect(await screen.findByText('완료')).toBeInTheDocument();
  expect(screen.queryByText(/잔여/)).toBeNull();
  expect(screen.queryByRole('button', { name: /잘못 입고 · 취소/ })).toBeNull();
});

it('다른 창고로 옮겨진 줄은 끝난 것으로 보고 남은 줄은 이어서 한다', async () => {
  const calls: Call[] = [];
  await renderScreen(calls, { quantity: 10, pendingQty: 10 }, true, {
    left: () => {
      throw new ApiError('x', 403, 'RECEIPT_LINE_WAREHOUSE_MISMATCH');
    },
  });

  expect(await screen.findByText('다른 창고로 옮겨졌어요')).toBeInTheDocument();
  expect(screen.getByText(/1종 4개/)).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '적치' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: /잘못 입고/ })).toHaveLength(1);
  expect(screen.queryByText(/입고 상태를 확인하지 못했어요/)).toBeNull();
  await waitFor(() =>
    expect(calls.map((call) => call.path)).toContain(
      '/ready-shipments?warehouseId=w-1&receiptLineIds=valid-neighbor'
    )
  );

  await userEvent.click(screen.getByRole('button', { name: '적치' }));
  expect(await screen.findByRole('dialog', { name: '적치' })).toHaveTextContent(
    '정상 이웃 상품'
  );
  expect(calls.every((call) => !call.method || call.method === 'GET')).toBe(
    true
  );
});

it('모두 옮겨진 입고면 새 입고를 시작할 수 있다', async () => {
  const calls: Call[] = [];
  await renderScreen(calls, { quantity: 10, pendingQty: 10 }, false, {
    left: () => {
      throw new ApiError('x', 403, 'RECEIPT_LINE_WAREHOUSE_MISMATCH');
    },
  });

  await screen.findByText('다른 창고로 옮겨졌어요');
  await userEvent.click(screen.getByRole('button', { name: '새 입고 시작' }));

  expect(await screen.findByText('담은 상품')).toBeInTheDocument();
  expect(calls.some((call) => call.path === '/inbound/simple')).toBe(false);
});

it('옮겼다가 이 창고로 되돌아온 줄은 이어서 적치한다', async () => {
  await renderScreen([], { quantity: 10, pendingQty: 10 }, false, {
    left: () =>
      receiptFixture({ receiptId: 'r-2', canceledQty: 3, pendingQty: 7 }),
  });

  await waitFor(() =>
    expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
  );
  expect(screen.getByText('3개 취소함')).toBeInTheDocument();
  expect(screen.queryByText('다른 창고로 옮겨졌어요')).toBeNull();
});

it.each([
  ['연결이 끊김', new NetworkError('offline')],
  [
    '조회 권한이 없음',
    new ApiError('x', 403, 'FORBIDDEN', undefined, undefined, [
      'inventory.stock.read',
    ]),
  ],
  ['까닭을 모르는 403', new ApiError('x', 403, 'FORBIDDEN')],
  ['코드 없는 403', new ApiError('x', 403)],
  ['줄을 찾지 못함', new ApiError('x', 404, 'NOT_FOUND')],
])('줄을 읽지 못하면 옮겨졌다고 하지 않는다. %s', async (_name, error) => {
  await renderScreen([], { quantity: 10, pendingQty: 10 }, true, {
    left: () => {
      throw error;
    },
  });

  expect(
    await screen.findByText(/입고 상태를 확인하지 못했어요/)
  ).toBeInTheDocument();
  expect(screen.queryByText('다른 창고로 옮겨졌어요')).toBeNull();
  expect(screen.getByRole('button', { name: '새 입고 시작' })).toBeDisabled();
});

it('조회 권한만 있으면 잘못 입고 · 취소가 보이지 않는다', async () => {
  await renderScreen([], {}, false, {
    permissions: { inboundShipmentOperate: false },
  });

  await waitFor(() =>
    expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
  );
  expect(screen.queryByRole('button', { name: /잘못 입고/ })).toBeNull();
});

it('취소 버튼 이름은 상품명과 옵션명을 함께 읽는다', async () => {
  await renderScreen([], {
    groupName: '여름 셔츠',
    quantity: 10,
    canceledQty: 0,
    returnedQty: 0,
    putawayFromOriginQty: 0,
    pendingQty: 10,
    canPutaway: true,
    putawayBlockReason: null,
    canCancel: true,
    cancelBlockReason: null,
  });

  expect(
    await screen.findByRole('button', {
      name: '여름 셔츠 코튼셔츠 잘못 입고 · 취소',
    })
  ).toBeInTheDocument();
});

it('모두 취소한 입고는 취소됨이다', async () => {
  await renderScreen([], {
    quantity: 10,
    canceledQty: 10,
    pendingQty: 0,
    canPutaway: false,
    putawayBlockReason: 'CANCELED',
    canCancel: false,
    cancelBlockReason: 'CANCELED',
  });

  expect(await screen.findByText('취소됨')).toBeInTheDocument();
  expect(screen.queryByText('10개 취소함')).toBeNull();
});

it('restores a malformed receipt as visible blocked guidance without a mutation', async () => {
  const calls: Call[] = [];
  await renderScreen(calls, {
    quantity: 5,
    putawayFromOriginQty: -1,
    pendingQty: 6,
    canCancel: false,
    cancelBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
    canPutaway: false,
    putawayBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
  });
  expect(await screen.findByText(/입고내역과 실물을 확인/)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: '적치' })
  ).not.toBeInTheDocument();
  expect(calls.every((call) => !call.method || call.method === 'GET')).toBe(
    true
  );
});

it('a blocked diagnostic row does not prevent a valid neighbor from resuming putaway', async () => {
  const calls: Call[] = [];
  await renderScreen(
    calls,
    {
      quantity: 5,
      putawayFromOriginQty: -1,
      pendingQty: 6,
      canCancel: false,
      cancelBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
      canPutaway: false,
      putawayBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
    },
    true
  );
  expect(await screen.findByText(/입고내역과 실물을 확인/)).toBeInTheDocument();
  expect(screen.getByText('정상 이웃 상품')).toBeInTheDocument();
  const buttons = screen.getAllByRole('button', { name: '적치' });
  expect(buttons).toHaveLength(1);
  expect(buttons[0]).toBeEnabled();
  await userEvent.click(buttons[0]);
  expect(await screen.findByRole('dialog', { name: '적치' })).toHaveTextContent(
    '정상 이웃 상품'
  );
  expect(calls.every((call) => !call.method || call.method === 'GET')).toBe(
    true
  );
});

it('담은 목록과 적치 대기에 기다리는 주문을 보이고, 다 적치하면 숨긴다', async () => {
  const user = userEvent.setup();
  await renderScreen([], undefined, false, {
    waiting: [{ skuId: 's1', orders: 2, qty: 5 }],
  });
  await waitFor(() =>
    expect(document.querySelector('[aria-busy]')).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );
  await user.click(screen.getByRole('button', { name: '스캔:8802' }));
  expect(
    await screen.findByText('기다리는 주문 2건 · 5개')
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /입고하기$/ }));
  await screen.findByText('적치 대기');
  expect(screen.getByText('기다리는 주문 2건 · 5개')).toBeInTheDocument();

  const open = screen.getByRole('button', { name: '적치' });
  await waitFor(() => expect(open).toBeEnabled());
  await user.click(open);
  const dialog = await screen.findByRole('dialog', { name: '적치' });
  scanHid(dialog, 'B-05-03');
  const submit = within(dialog).getByRole('button', { name: '적치' });
  await waitFor(() => expect(submit).toBeEnabled());
  await user.click(submit);
  expect(await screen.findByText('완료')).toBeInTheDocument();
  expect(screen.queryByText(/기다리는 주문/)).not.toBeInTheDocument();
});

it('일부만 적치하면 남은 기다리는 주문을 다시 읽어 보인다', async () => {
  const waiting = [{ skuId: 's1', orders: 2, qty: 5 }];
  await renderScreen([], {}, false, { waiting });
  const open = await screen.findByRole('button', { name: '적치' });
  await waitFor(() => expect(open).toBeEnabled());
  expect(
    await screen.findByText('기다리는 주문 2건 · 5개')
  ).toBeInTheDocument();
  await userEvent.click(open);
  const dialog = await screen.findByRole('dialog', { name: '적치' });
  expect(
    await within(dialog).findByText(/기다리는 주문 2건 · 5개/)
  ).toBeInTheDocument();
  waiting[0] = { skuId: 's1', orders: 1, qty: 3 };
  const keypad = within(dialog).getByRole('button', { name: '지우기' });
  await userEvent.click(keypad);
  scanHid(keypad, 'B-05-03');
  const submit = within(dialog).getByRole('button', { name: '적치' });
  await waitFor(() => expect(submit).toBeEnabled());
  await userEvent.click(submit);
  expect(await screen.findByText(/잔여 18개/)).toBeInTheDocument();
  expect(
    await screen.findByText('기다리는 주문 1건 · 3개')
  ).toBeInTheDocument();
});

it('담은 상품은 방금 담은 것이 맨 위에 오고, 등록 버튼에 종류와 개수가 보인다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:8801' }));
  await screen.findByText('코튼셔츠');
  await userEvent.click(screen.getByRole('button', { name: '스캔:7701' }));
  await userEvent.click(screen.getByRole('button', { name: '스캔:7701' }));
  await waitFor(() =>
    expect(screen.getByLabelText('면바지 수량')).toHaveTextContent('2')
  );

  const cart = screen.getByRole('complementary', { name: '담은 상품' });
  const rows = within(cart).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('면바지');
  expect(rows[1]).toHaveTextContent('코튼셔츠');
  // 담은 상품을 기기에 저장한 뒤에 등록 버튼이 켜진다
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '3개 입고하기' })).toBeEnabled()
  );
  expect(screen.getByText('담은 상품 2종 · 3개')).toBeInTheDocument();
});

it('검색한 상품은 카드로 보이고 카드에 미발송 주문 수와 상품 정보 버튼이 있다', async () => {
  await renderScreen([], undefined, false, {
    waiting: [{ skuId: 's1', orders: 2, qty: 5 }],
  });
  await waitFor(() =>
    expect(document.querySelector('[aria-busy]')).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );
  await userEvent.type(
    screen.getByLabelText('상품명·코드 검색'),
    '셔츠{Enter}'
  );
  const tile = await screen.findByRole('button', { name: '코튼셔츠 선택' });
  expect(tile).toHaveTextContent('CT-001');
  expect(tile).toHaveTextContent('미발송 주문 2건');
  expect(
    screen.getByRole('button', { name: '코튼셔츠 상품 정보' })
  ).toBeInTheDocument();
  expect(screen.getByText('1개 상품')).toBeInTheDocument();
});

it('찍은 줄을 지우고 검색으로 다시 담으면 예전 스캔 표시가 남지 않는다', async () => {
  await renderScreen([]);
  await screen.findByText('간편입고');
  await userEvent.click(screen.getByRole('button', { name: '스캔:8802' }));
  await screen.findByText('방금 찍음 +20');
  await userEvent.click(screen.getByRole('button', { name: '코튼셔츠 삭제' }));
  await waitFor(() =>
    expect(screen.queryByLabelText('코튼셔츠 수량')).not.toBeInTheDocument()
  );
  await userEvent.type(
    await screen.findByLabelText('상품명·코드 검색'),
    '셔츠{Enter}'
  );
  await userEvent.click(
    await screen.findByRole('button', { name: '코튼셔츠 선택' })
  );
  await userEvent.keyboard('{Enter}');
  await waitFor(() =>
    expect(screen.getByLabelText('코튼셔츠 수량')).toBeInTheDocument()
  );
  expect(screen.queryByText(/방금 찍음/)).not.toBeInTheDocument();
});
