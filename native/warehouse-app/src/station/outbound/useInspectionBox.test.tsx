import 'fake-indexeddb/auto';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session-context';
import type { Session } from '../../core/auth/session';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import { ApiError } from '../../core/data/httpClient';
import {
  OperationContext,
  type WorkRuntime,
} from '../../core/operations/OperationContext';
import { WorkBoundary } from '../../core/operations/WorkBoundary';
import { AreaContext } from '../../core/operations/workArea';
import type { StoredOperation } from '../../core/operations/operationStore';
import type { ShipmentByWaybill } from '../../domains/outbound/types';
import {
  createOutboundServer,
  createTestRuntime,
  type FakeBox,
} from './__fixtures__/outboundServer';
import {
  STATION_FORCE_REASON,
  INTAKE_BLOCKED_MESSAGE,
  UNCERTAIN_SCAN_MESSAGE,
  otherWorkMessage,
  useInspectionBox,
  type InspectionBoxEvents,
} from './useInspectionBox';

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

const BOX: FakeBox = {
  shipmentId: 's-1',
  trackingNo: '421033881907',
  batchId: 'b-1',
  lines: [
    {
      id: 'l-1',
      skuId: 'sku-1',
      name: '컬러크림',
      qty: 2,
      barcode: 'A',
      locations: [{ code: 'A-03-2', qty: 2 }],
    },
    {
      id: 'l-2',
      skuId: 'sku-2',
      name: '집게핀',
      qty: 2,
      barcode: 'B',
      locations: [{ code: 'B-11-1', qty: 2 }],
    },
  ],
};

let box: ReturnType<typeof useInspectionBox>;
function Probe({
  found,
  events,
}: {
  found: ShipmentByWaybill;
  events: InspectionBoxEvents;
}) {
  box = useInspectionBox(found, events);
  return (
    <p data-testid="progress">
      {box.progress
        .map((p) => `${p.shipmentLineId}:${p.pickedQty}/${p.qty}`)
        .join(',')}
    </p>
  );
}

function mount(
  runtime: WorkRuntime,
  found: ShipmentByWaybill,
  events: InspectionBoxEvents
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <SessionProvider session={session}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={runtime.runner}>
          <OperationContext.Provider value={runtime}>
            <WorkBoundary>
              <Probe found={found} events={events} />
            </WorkBoundary>
          </OperationContext.Provider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
}

const newEvents = () => ({
  onAccepted: vi.fn(),
  onShipped: vi.fn(),
  onRejected: vi.fn(),
  onExcess: vi.fn(),
  onWithdrawn: vi.fn(),
});
const progress = () => screen.getByTestId('progress').textContent;

async function setup(fake: FakeBox = BOX) {
  const server = createOutboundServer({ boxes: [fake] });
  const runtime = createTestRuntime(server);
  const found = await server.request<ShipmentByWaybill>({
    path: `/shipments/by-waybill?trackingNo=${fake.trackingNo}`,
  });
  const events = newEvents();
  const view = mount(runtime, found, events);
  await waitFor(() => expect(box.intakeBlocked).toBe(false));
  const saved = () =>
    runtime.store.draft<Array<{ id: string; data: { barcode: string } }>>(
      `scope:scan:outbound:${fake.shipmentId}`
    );
  return { server, runtime, found, events, view, saved };
}

describe('useInspectionBox — 상자 하나의 스캔 큐(스펙 §6.3·§10.1)', () => {
  it('A, A, B 를 찍은 순서와 수량 그대로 보낸다 — 응답이 늦어도', async () => {
    const { server, saved } = await setup();
    const release = server.holdSends();
    act(() => {
      box.accept('A', 1);
      box.accept('A', 1);
      box.accept('B', 1);
    });
    await waitFor(async () => expect(await saved()).toHaveLength(3));
    release();
    await waitFor(async () => expect(await saved()).toHaveLength(0));
    expect(server.scans.map((s) => s.barcode)).toEqual(['A', 'A', 'B']);
    expect(progress()).toBe('l-1:2/2,l-2:1/2');
  });

  it('수량을 실어 보낸다', async () => {
    const { server } = await setup();
    act(() => {
      box.accept('B', 2);
    });
    await waitFor(() =>
      expect(server.scans).toEqual([
        expect.objectContaining({ barcode: 'B', quantity: 2 }),
      ])
    );
  });

  it('응답을 잃으면 입력을 막고, 다시 맞출 때 같은 키를 쓴다 — 두 번 반영하지 않는다', async () => {
    const { server, runtime, saved } = await setup();
    server.loseResponses(true);
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(async () =>
      expect((await runtime.store.pending('scope'))[0]).toMatchObject({
        status: 'uncertain',
        leaseExpiresAt: 0,
      })
    );
    await waitFor(() => expect(box.intakeBlocked).toBe(true));
    let accepted = true;
    act(() => {
      accepted = box.accept('B', 1);
    });
    expect(accepted).toBe(false);
    expect((await saved())?.map((e) => e.data.barcode)).toEqual(['A']);
    server.loseResponses(false);
    await act(async () => runtime.runner.retryPending());
    await waitFor(async () => expect(await saved()).toHaveLength(0));
    expect(server.scanCalls).toHaveLength(5);
    expect(new Set(server.scanCalls).size).toBe(1);
    expect(server.scans).toHaveLength(1);
    await waitFor(() => expect(box.intakeBlocked).toBe(false));
  });

  it('다시 열면 저장된 스캔을 원래 키로 다시 보낸다', async () => {
    const { server, runtime, found, events, view, saved } = await setup();
    server.loseResponses(true);
    act(() => {
      box.accept('A', 1);
      box.accept('B', 1);
    });
    await waitFor(async () =>
      expect((await runtime.store.pending('scope'))[0]).toMatchObject({
        status: 'uncertain',
        leaseExpiresAt: 0,
      })
    );
    await waitFor(async () => expect(await saved()).toHaveLength(2));
    const before = (await saved()) ?? [];
    view.unmount();
    server.loseResponses(false);
    const reopened = createTestRuntime(server, undefined, runtime.store);
    mount(reopened, found, events);
    await act(async () => reopened.runner.retryPending());
    await waitFor(async () => expect(await saved()).toHaveLength(0));
    expect(server.scans.map((s) => s.key)).toEqual(before.map((e) => e.id));
    await waitFor(() => expect(progress()).toBe('l-1:1/2,l-2:1/2'));
  });

  it('스캔 저장에 실패하면 그 스캔을 지키고, 다음 입력을 막는다', async () => {
    const { server, runtime, saved } = await setup();
    const original = runtime.store.draft;
    let diskFull = true;
    vi.spyOn(runtime.store, 'draft').mockImplementation(async (id, update) => {
      if (id.includes(':scan:') && update && diskFull)
        throw new Error('disk full');
      return original(id, update);
    });
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(() => expect(box.storageError).toBeTruthy());
    let accepted = true;
    act(() => {
      accepted = box.accept('B', 1);
    });
    expect(accepted).toBe(false);
    diskFull = false;
    await act(async () => box.retryHead());
    await waitFor(() =>
      expect(server.scans.map((s) => s.barcode)).toEqual(['A'])
    );
    await waitFor(async () => expect(await saved()).toHaveLength(0));
  });

  it('서버가 거절한 스캔은 반영 없이 알리고, 다음 스캔을 받는다', async () => {
    const { events, saved } = await setup();
    act(() => {
      box.accept('X', 1);
    });
    await waitFor(() =>
      expect(events.onRejected).toHaveBeenCalledWith(
        '이 송장에 없는 상품이에요',
        'X',
        undefined
      )
    );
    await waitFor(async () => expect(await saved()).toHaveLength(0));
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(() => expect(progress()).toBe('l-1:1/2,l-2:0/2'));
    expect(events.onAccepted).toHaveBeenCalledWith('l-1', 1, 'A', 1);
    expect(box.lastScan).toEqual({ barcode: 'A', shipmentLineId: 'l-1' });
  });

  it('저장된 작업을 다 확인하기 전엔 입력을 받지 않는다', async () => {
    const server = createOutboundServer({ boxes: [BOX] });
    const runtime = createTestRuntime(server);
    const found = await server.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?trackingNo=${BOX.trackingNo}`,
    });
    const restore = runtime.runner.restore;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(runtime.runner, 'restore').mockImplementation(async () => {
      await gate;
      await restore();
    });
    mount(runtime, found, newEvents());
    await screen.findByTestId('progress');
    expect(box.intakeBlocked).toBe(true);
    expect(box.accept('A', 1)).toBe(false);
    release();
    await waitFor(() => expect(box.intakeBlocked).toBe(false));
    expect(server.scanCalls).toHaveLength(0);
  });

  it('출고 뒤에 줄 서 있던 스캔은 보내지 않고 알린다', async () => {
    const { server, events, saved } = await setup({
      ...BOX,
      lines: [{ ...BOX.lines[0], qty: 1 }],
    });
    const release = server.holdSends();
    act(() => {
      box.accept('A', 1);
      box.accept('A', 1);
    });
    await waitFor(async () => expect(await saved()).toHaveLength(2));
    release();
    await waitFor(() => expect(events.onShipped).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(events.onExcess).toHaveBeenCalledTimes(1));
    expect(server.scans).toHaveLength(1);
  });

  it('settle 은 앞 스캔이 다 보내진 뒤에 풀린다', async () => {
    const { server } = await setup();
    const release = server.holdSends();
    act(() => {
      box.accept('A', 1);
    });
    let settled = false;
    const done = box.settle().then(() => {
      settled = true;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(settled).toBe(false);
    release();
    await act(async () => done);
    expect(server.scans).toHaveLength(1);
  });

  it('결과를 모르는 스캔이 남으면 이 상자만 막고, settle 은 확인할 일로 넘겨 바로 끝난다', async () => {
    const { server, runtime, saved } = await setup();
    server.loseResponses(true);
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(async () =>
      expect((await runtime.store.pending('scope'))[0]).toMatchObject({
        status: 'uncertain',
        leaseExpiresAt: 0,
      })
    );
    await waitFor(() => expect(box.intakeBlocked).toBe(true));
    expect(box.accept('A', 1)).toBe(false);
    await expect(box.settle()).resolves.toBe('checking');
    expect(box.checking).toEqual([
      { barcode: 'A', quantity: 1, name: '컬러크림' },
    ]);
    // 내려놓아도 스캔은 저장돼 있다 — 다시 열면 같은 키로 맞춘다
    expect((await saved())?.map((e) => e.data.barcode)).toEqual(['A']);
    await waitFor(async () =>
      expect(await runtime.store.draft('scope:box-check-labels')).toEqual({
        's-1': { trackingNo: '4210-3388-1907', items: { A: '컬러크림' } },
      })
    );
  });

  it('기다리던 settle 도 그 사이 스캔이 불확실해지면 확인할 일로 넘기고 끝난다 — 매달리지 않는다', async () => {
    const { server } = await setup();
    const release = server.holdSends();
    server.loseResponses(true);
    let settling!: Promise<unknown>;
    act(() => {
      box.accept('A', 1);
      settling = box.settle();
    });
    release();
    await expect(settling).resolves.toBe('checking');
  });

  it('저장하지 못한 스캔은 여전히 내려놓기를 거절한다', async () => {
    const { runtime } = await setup();
    const draft = runtime.store.draft.bind(runtime.store);
    runtime.store.draft = (async (
      id: string,
      update?: (v: unknown) => unknown
    ) => {
      if (update && id.includes(':scan:')) throw new Error('disk full');
      return draft(id, update as never);
    }) as typeof runtime.store.draft;
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(() => expect(box.storageError).toBeTruthy());
    await expect(box.settle()).rejects.toThrow(UNCERTAIN_SCAN_MESSAGE);
  });

  it('다른 상자의 확인 못 한 스캔은 이 상자를 막지 않는다', async () => {
    const server = createOutboundServer({ boxes: [BOX] });
    const runtime = createTestRuntime(server);
    await runtime.store.begin({
      id: 'foreign',
      scope: 'scope',
      resource: '/shipments/other',
      path: '/shipments/other/simple-outbound-scans',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: 'A', quantity: 1 }),
    });
    await runtime.store.finish('foreign', 'uncertain');
    const found = await server.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?trackingNo=${BOX.trackingNo}`,
    });
    mount(runtime, found, newEvents());
    await screen.findByTestId('progress');
    await act(async () => runtime.runner.restore());
    await waitFor(() => expect(box.intakeBlocked).toBe(false));
    act(() => {
      expect(box.accept('A', 1)).toBe(true);
    });
    await waitFor(() => expect(progress()).toBe('l-1:1/2,l-2:0/2'));
    expect(box.checking).toEqual([]);
  });

  it('다른 일(입고 등)의 확인 못 한 작업은 여전히 입력을 막고 그 작업을 알리지만, 보낼 스캔이 없는 상자는 내려놓을 수 있다', async () => {
    const server = createOutboundServer({ boxes: [BOX] });
    const runtime = createTestRuntime(server);
    await runtime.store.begin({
      id: 'inbound',
      scope: 'scope',
      resource: '/inbound/simple:w',
      path: '/inbound/simple',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: 'A', quantity: 1 }),
    });
    await runtime.store.finish('inbound', 'uncertain');
    const found = await server.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?trackingNo=${BOX.trackingNo}`,
    });
    mount(runtime, found, newEvents());
    await screen.findByTestId('progress');
    await act(async () => runtime.runner.restore());
    await waitFor(() => expect(box.intakeBlocked).toBe(true));
    expect(box.accept('A', 1)).toBe(false);
    expect(box.blockedMessage()).toBe(otherWorkMessage('입고'));
    await expect(box.settle()).resolves.toBe('settled');
  });

  it('강제출고를 보내는 동안에는 보낼 스캔이 없어도 내려놓기를 거절한다', async () => {
    const { server } = await setup();
    const release = server.holdWrites();
    let forcing!: Promise<void>;
    act(() => {
      forcing = box.forceOut();
    });
    // 보내기 시작한 그 렌더에서도 — 화면이 아직 «보내는 중» 으로 다시 그려지기 전
    await expect(box.settle()).rejects.toThrow(UNCERTAIN_SCAN_MESSAGE);
    await waitFor(() =>
      expect(
        server.requests.filter((r) =>
          r.path.endsWith('/simple-outbound-forces')
        )
      ).toHaveLength(1)
    );
    await expect(box.settle()).rejects.toThrow(UNCERTAIN_SCAN_MESSAGE);
    release();
    await act(async () => forcing);
  });

  it('보내던 스캔을 기다리는 사이 다른 일의 결과 모름이 생겨도 그 스캔이 반영되면 내려놓는다', async () => {
    const { server, runtime } = await setup();
    const release = server.holdSends();
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(() => expect(server.scanCalls).toHaveLength(1));
    let settling!: Promise<unknown>;
    act(() => {
      settling = box.settle();
    });
    await runtime.store.begin({
      id: 'inbound',
      scope: 'scope',
      resource: '/inbound/simple:w',
      path: '/inbound/simple',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: 'A', quantity: 1 }),
    });
    await runtime.store.finish('inbound', 'uncertain');
    await act(async () => runtime.runner.restore());
    await waitFor(() => expect(box.intakeBlocked).toBe(true));
    release();
    await expect(settling).resolves.toBe('settled');
  });

  it('서버 연결을 확인하지 못한 동안에는 다른 일이 남아 있어도 그 일을 탓하지 않는다', async () => {
    const server = createOutboundServer({ boxes: [BOX] });
    const runtime = createTestRuntime(server);
    const found = await server.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?trackingNo=${BOX.trackingNo}`,
    });
    const inbound = {
      id: 'inbound',
      path: '/inbound/simple',
      status: 'uncertain',
    } as StoredOperation;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={runtime.runner}>
            <OperationContext.Provider value={runtime}>
              <AreaContext.Provider
                value={{
                  operations: [inbound],
                  scope: 'scope',
                  problem: true,
                  restoring: false,
                  recheck: async () => {},
                }}
              >
                <Probe found={found} events={newEvents()} />
              </AreaContext.Provider>
            </OperationContext.Provider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    await screen.findByTestId('progress');
    expect(box.intakeBlocked).toBe(true);
    expect(box.blockedMessage()).toBe(INTAKE_BLOCKED_MESSAGE);
    await expect(box.settle()).rejects.toThrow(UNCERTAIN_SCAN_MESSAGE);
  });

  it('이 상자의 스캔이 로그인 만료로 결과를 모르면 다른 일이 있어도 내려놓기를 거절하고 앞 스캔을 알린다', async () => {
    const server = createOutboundServer({ boxes: [BOX] });
    const runtime = createTestRuntime({
      request: async <T,>(
        o: Parameters<typeof server.request>[0]
      ): Promise<T> => {
        if (o.path.endsWith('/simple-outbound-scans'))
          throw new ApiError('로그인 만료', 401, 'UNAUTHORIZED');
        return server.request<T>(o);
      },
    });
    const found = await server.request<ShipmentByWaybill>({
      path: `/shipments/by-waybill?trackingNo=${BOX.trackingNo}`,
    });
    mount(runtime, found, newEvents());
    await waitFor(() => expect(box.intakeBlocked).toBe(false));
    act(() => {
      box.accept('A', 1);
    });
    await waitFor(async () =>
      expect((await runtime.store.pending('scope'))[0]?.status).toBe(
        'uncertain'
      )
    );
    await runtime.store.begin({
      id: 'inbound',
      scope: 'scope',
      resource: '/inbound/simple:w',
      path: '/inbound/simple',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: 'A', quantity: 1 }),
    });
    await runtime.store.finish('inbound', 'uncertain');
    await act(async () => runtime.runner.restore());
    await waitFor(() => expect(box.intakeBlocked).toBe(true));
    expect(box.blockedMessage()).toBe(INTAKE_BLOCKED_MESSAGE);
    await expect(box.settle()).rejects.toThrow(UNCERTAIN_SCAN_MESSAGE);
  });

  it('내려놓은 상자의 늦은 결과는 화면에 알리지 않고, 뒤에 줄 선 스캔도 보내지 않는다', async () => {
    const { server, runtime, events, view, saved } = await setup();
    server.loseResponses(true);
    act(() => {
      box.accept('A', 1);
      box.accept('B', 1);
    });
    await waitFor(() => expect(box.checking).toHaveLength(1));
    await expect(box.settle()).resolves.toBe('checking');
    view.unmount();
    server.loseResponses(false);
    const id = (await runtime.store.pending('scope'))[0].id;
    await act(async () => {
      await runtime.runner.recheck([id]);
    });
    expect(await runtime.store.get(id)).toMatchObject({ status: 'confirmed' });
    await act(async () => {});
    expect(events.onAccepted).not.toHaveBeenCalled();
    expect(events.onRejected).not.toHaveBeenCalled();
    // B 는 박스를 다시 열 때까지 보내지 않는다
    expect(server.scans.filter((scan) => scan.barcode === 'B')).toHaveLength(0);
    expect((await saved())?.map((e) => e.data.barcode)).toEqual(['B']);
  });

  it('확인 중이던 마지막 스캔이 다시 확인으로 출고되면, 뒤에 줄 선 스캔은 여전히 «반영 안 됨» 으로 알린다', async () => {
    const { server, runtime, events, view } = await setup();
    events.onShipped.mockImplementation(() => view.unmount());
    act(() => {
      box.accept('A', 2);
      box.accept('B', 1);
    });
    await waitFor(() => expect(progress()).toBe('l-1:2/2,l-2:1/2'));
    server.loseResponses(true);
    act(() => {
      box.accept('B', 1);
      box.accept('B', 1);
    });
    await waitFor(() => expect(box.checking).toHaveLength(1));
    server.loseResponses(false);
    const id = (await runtime.store.pending('scope'))[0].id;
    await act(async () => {
      await runtime.runner.recheck([id]);
    });
    await waitFor(() => expect(events.onShipped).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(events.onExcess).toHaveBeenCalledTimes(1));
  });

  it('강제출고는 고정 사유로 보내고, 출고되면 알린다', async () => {
    const { server, events } = await setup();
    await act(async () => box.forceOut());
    expect(server.forces).toEqual([
      { shipmentId: 's-1', reason: STATION_FORCE_REASON },
    ]);
    expect(events.onShipped).toHaveBeenCalledTimes(1);
  });
});
