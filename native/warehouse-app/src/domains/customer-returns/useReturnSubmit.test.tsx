import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session-context';
import type { Session } from '../../core/auth/session';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import {
  createReturnsServer,
  WAREHOUSE_ID,
  type FakeReturn,
} from '../../station/returns/__fixtures__/returnsServer';
import { arrivalsInFlight, forgetReturns, sentReturns } from './sentReturns';
import { markCurrent, scanTally, startTally, type Tally } from './tally';
import type { ReturnView } from './types';
import { useReturnSubmit, type SubmitResult } from './useReturnSubmit';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const RETURN: FakeReturn = {
  id: 'cr-1',
  orderNo: 'O-1',
  customerName: '한가람',
  status: 'expected',
  requestedAt: '2026-10-23T01:00:00.000Z',
  lines: [
    {
      id: 'l-1',
      productName: '실크 앰플',
      items: [
        { id: 'a', skuName: '실크 앰플', expectedQty: 2, barcodes: ['A'] },
      ],
    },
    {
      id: 'l-2',
      productName: '브라운 크림',
      items: [
        { id: 'b', skuName: '브라운 크림', expectedQty: 1, barcodes: ['B'] },
      ],
    },
  ],
};

const PARTLY: FakeReturn = {
  ...RETURN,
  status: 'arrived',
  lines: RETURN.lines.map((line) => ({
    ...line,
    items: line.items.map((item) =>
      item.id === 'a' ? { ...item, arrivedQty: 1 } : item
    ),
  })),
};

const ARRIVED: FakeReturn = {
  ...RETURN,
  status: 'arrived',
  lines: RETURN.lines.map((line) => ({
    ...line,
    items: line.items.map((item) => ({
      ...item,
      arrivedQty: item.expectedQty,
    })),
  })),
};

function counted(view: ReturnView, codes: string[]): Tally {
  return codes.reduce((tally, code) => {
    const result = scanTally(view, tally, code);

    if (result.kind === 'unknown') throw new Error(`unknown ${code}`);

    return result.tally;
  }, startTally(view));
}

function held(view: ReturnView, tally: Tally): Tally {
  const next = markCurrent(view, tally, 'good', 'held');

  if (!next) throw new Error('cannot hold');

  return next;
}

function setup(init: FakeReturn = RETURN, isOldCore = false) {
  const server = createReturnsServer({ returns: [init] });
  server.config.isOldCore = isOldCore;
  const queryClient = new QueryClient();

  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={{ request: server.request }}>
          {children}
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  const open = ({ remember = false } = {}) => {
    const opened = server.view(init.id);

    return renderHook(
      () => useReturnSubmit(opened, WAREHOUSE_ID, { remember }),
      { wrapper }
    );
  };

  const writes = () =>
    server.requests
      .filter((request) => request.method === 'POST')
      .map((request) => request.path.split('/').at(-1));

  return { server, open, writes };
}

async function run(send: () => Promise<SubmitResult>): Promise<SubmitResult> {
  return await act(send);
}

const HELD_RESULT = [
  { customerReturnItemId: 'a', accepted: 2, rejected: 0, held: 0 },
  { customerReturnItemId: 'b', accepted: 0, rejected: 0, held: 1 },
];

describe('useReturnSubmit', () => {
  it('다 왔으면 도착에 검수를 실어 한 번만 보낸다', async () => {
    const { server, open, writes } = setup(PARTLY);
    const { result } = open();
    const start = result.current.view;
    const onArrived = vi.fn<(next: Tally) => void>();

    const sent = await run(() =>
      result.current.submit(
        held(start, counted(start, ['A', 'B'])),
        'inspect',
        onArrived
      )
    );

    expect(writes()).toEqual(['arrivals']);
    expect(server.arrivalCalls[0].body).toEqual({
      warehouseId: WAREHOUSE_ID,
      items: [
        { customerReturnItemId: 'a', quantity: 1, knownArrivedQty: 1 },
        { customerReturnItemId: 'b', quantity: 1, knownArrivedQty: 0 },
      ],
      idempotencyKey: expect.any(String),
      inspection: HELD_RESULT,
    });
    expect(sent).toEqual({ kind: 'done', view: start, items: HELD_RESULT });
    expect(server.view('cr-1').status).toBe('held');
    expect(onArrived).not.toHaveBeenCalled();
    expect(result.current.pending).toBeNull();
  });

  it('그사이 도착 수량이 바뀌었으면 거절되고 아무것도 남지 않는다', async () => {
    const { server, open } = setup();
    const { result } = open();
    const tally = counted(result.current.view, ['A']);
    server.arrive('cr-1', 'a', 1);

    const sent = await run(() =>
      result.current.submit(tally, 'short', vi.fn())
    );

    expect(sent).toMatchObject({ kind: 'rejected', error: { status: 409 } });
    expect(server.view('cr-1').lines[0].items[0].arrivedQty).toBe(1);
  });

  it('검수를 버리는 옛 core 면 도착한 수량으로 검수를 따로 보낸다', async () => {
    const { server, open, writes } = setup(RETURN, true);
    const { result } = open();
    const start = result.current.view;
    const tally = held(start, counted(start, ['A', 'A', 'B']));
    const onArrived = vi.fn<(next: Tally) => void>();

    const sent = await run(() =>
      result.current.submit(tally, 'inspect', onArrived)
    );

    expect(writes()).toEqual(['arrivals', 'inspection']);
    expect(server.inspectionCalls[0].body).toEqual({ items: HELD_RESULT });
    expect(sent).toEqual({
      kind: 'done',
      view: result.current.view,
      items: HELD_RESULT,
    });
    expect(result.current.view.lines[0].items[0].arrivedQty).toBe(2);
    expect(onArrived).toHaveBeenCalledTimes(1);
    expect(onArrived.mock.calls[0][0].counts.size).toBe(0);
    expect(onArrived.mock.calls[0][0].marks).toEqual(tally.marks);
    expect(result.current.busy).toBe(false);
    expect(result.current.pending).toBeNull();
  });

  it('새로 찍은 것이 없으면 검수만 보낸다', async () => {
    const { open, writes } = setup(ARRIVED);
    const { result } = open();
    const onArrived = vi.fn<(next: Tally) => void>();

    const sent = await run(() =>
      result.current.submit(
        startTally(result.current.view),
        'inspect',
        onArrived
      )
    );

    expect(sent.kind).toBe('done');
    expect(writes()).toEqual(['inspection']);
    expect(onArrived).not.toHaveBeenCalled();
  });

  it('덜 왔으면 도착만 보낸다', async () => {
    const { open, writes } = setup();
    const { result } = open();

    const sent = await run(() =>
      result.current.submit(
        counted(result.current.view, ['A']),
        'short',
        vi.fn()
      )
    );

    expect(sent).toEqual({ kind: 'short' });
    expect(writes()).toEqual(['arrivals']);
  });

  it('덜 왔는데 새로 찍은 것이 없으면 아무것도 보내지 않는다', async () => {
    const { open, writes } = setup(ARRIVED);
    const { result } = open();

    const sent = await run(() =>
      result.current.submit(startTally(result.current.view), 'short', vi.fn())
    );

    expect(sent).toEqual({ kind: 'ignored' });
    expect(writes()).toEqual([]);
  });

  it.each([true, false])(
    '도착 응답이 끊기면 같은 키와 본문으로 다시 보내 검수까지 끝낸다 (반영됨: %s)',
    async (applied) => {
      const { server, open, writes } = setup();
      const { result } = open();
      const start = result.current.view;
      const tally = held(start, counted(start, ['A', 'A', 'B']));
      const onArrived = vi.fn<(next: Tally) => void>();
      server.failNext({ write: 'arrivals', applied });

      const first = await run(() =>
        result.current.submit(tally, 'inspect', onArrived)
      );

      expect(first).toEqual({ kind: 'uncertain' });
      expect(result.current.pending).toEqual({
        stage: 'arrival',
        then: 'inspect',
      });
      expect(result.current.busy).toBe(false);
      expect(onArrived).not.toHaveBeenCalled();

      const second = await run(() => result.current.retry(onArrived));

      expect(second.kind).toBe('done');
      expect(writes()).toEqual(['arrivals', 'arrivals']);
      const posts = server.requests.filter((r) => r.path.endsWith('/arrivals'));
      expect(posts[1].body).toEqual(posts[0].body);
      expect(server.view('cr-1').lines[0].items[0].arrivedQty).toBe(2);
      expect(server.inspections).toEqual([
        { returnId: 'cr-1', body: { items: HELD_RESULT } },
      ]);
      expect(onArrived).not.toHaveBeenCalled();
      expect(result.current.pending).toBeNull();
    }
  );

  it('덜 온 도착의 응답이 끊기면 다시 보낼 때도 도착만 보낸다', async () => {
    const { server, open, writes } = setup();
    const { result } = open();
    server.failNext({ write: 'arrivals', status: 503 });
    await run(() =>
      result.current.submit(
        counted(result.current.view, ['A']),
        'short',
        vi.fn()
      )
    );

    expect(result.current.pending).toEqual({ stage: 'arrival', then: 'short' });
    expect(await run(() => result.current.retry(vi.fn()))).toEqual({
      kind: 'short',
    });
    expect(writes()).toEqual(['arrivals', 'arrivals']);
  });

  it('검수 응답이 끊기면 같은 검수만 다시 보낸다', async () => {
    const { server, open, writes } = setup(RETURN, true);
    const { result } = open();
    const start = result.current.view;
    server.failNext({ write: 'inspection', applied: true });

    const first = await run(() =>
      result.current.submit(
        held(start, counted(start, ['A', 'A', 'B'])),
        'inspect',
        vi.fn()
      )
    );

    expect(first).toEqual({ kind: 'uncertain' });
    expect(result.current.pending).toEqual({ stage: 'inspection' });

    const second = await run(() => result.current.retry(vi.fn()));

    expect(second).toMatchObject({ kind: 'done', items: HELD_RESULT });
    expect(writes()).toEqual(['arrivals', 'inspection', 'inspection']);
    expect(server.inspectionCalls[1].body).toEqual(
      server.inspectionCalls[0].body
    );
  });

  it('결과를 모르는 것이 남아 있으면 새로 보내지 않는다', async () => {
    const { server, open, writes } = setup();
    const { result } = open();
    const start = result.current.view;
    server.failNext({ write: 'arrivals' });
    await run(() =>
      result.current.submit(counted(start, ['A']), 'short', vi.fn())
    );

    const other = await run(() =>
      result.current.submit(counted(start, ['A', 'A', 'B']), 'inspect', vi.fn())
    );

    expect(other).toEqual({ kind: 'ignored' });
    expect(writes()).toEqual(['arrivals']);
    expect(result.current.pending).toEqual({ stage: 'arrival', then: 'short' });
  });

  it('거절되면 다시 읽은 반품을 돌려주고 다시 보낼 것을 남기지 않는다', async () => {
    const { server, open, writes } = setup();
    const { result } = open();
    const tally = counted(result.current.view, ['A']);
    server.setStatus('cr-1', 'cancelled');

    const sent = await run(() =>
      result.current.submit(tally, 'short', vi.fn())
    );

    expect(sent).toMatchObject({
      kind: 'rejected',
      error: { status: 409 },
      latest: { status: 'cancelled' },
    });
    expect(result.current.pending).toBeNull();
    expect(await run(() => result.current.retry(vi.fn()))).toEqual({
      kind: 'ignored',
    });
    expect(writes()).toEqual(['arrivals']);
  });

  it('다시 보낸 것이 거절돼도 다시 보낼 것을 남기지 않는다', async () => {
    const { server, open } = setup();
    const { result } = open();
    server.failNext({ write: 'arrivals' });
    await run(() =>
      result.current.submit(
        counted(result.current.view, ['A']),
        'short',
        vi.fn()
      )
    );
    server.setStatus('cr-1', 'cancelled');

    const sent = await run(() => result.current.retry(vi.fn()));

    expect(sent.kind).toBe('rejected');
    expect(result.current.pending).toBeNull();
  });

  it('거절 뒤 다시 읽지도 못하면 latest 가 null 이다', async () => {
    const { server, open } = setup();
    const { result } = open();
    const tally = counted(result.current.view, ['A']);
    server.setStatus('cr-1', 'cancelled');
    server.failNext({ method: 'GET' });

    const sent = await run(() =>
      result.current.submit(tally, 'short', vi.fn())
    );

    expect(sent).toMatchObject({ kind: 'rejected', latest: null });
    expect(result.current.busy).toBe(false);
  });

  it('같은 순간 두 번 부르면 두 번째는 무시한다', async () => {
    const { server, open, writes } = setup(ARRIVED);
    const { result } = open();
    const tally = startTally(result.current.view);
    const release = server.holdWrites();
    const { submit } = result.current;
    let first: Promise<SubmitResult> | undefined;
    let second: Promise<SubmitResult> | undefined;

    act(() => {
      first = submit(tally, 'inspect', vi.fn());
      second = submit(tally, 'inspect', vi.fn());
    });

    expect(await second).toEqual({ kind: 'ignored' });
    expect(result.current.busy).toBe(true);

    await act(async () => {
      release();
      await first;
    });

    expect((await first)?.kind).toBe('done');
    expect(writes()).toEqual(['inspection']);
  });

  it('보내는 중에 다시 열면 진행 중인 도착의 키를 이어 쓴다', async () => {
    const { server, open } = setup();
    const before = open();
    const release = server.holdWrites();
    let first: Promise<SubmitResult> | undefined;
    act(() => {
      first = before.result.current.submit(
        counted(before.result.current.view, ['A']),
        'short',
        vi.fn()
      );
    });
    before.unmount();

    const after = open();
    await act(async () => {
      release();
      await first;
    });
    await run(() =>
      after.result.current.submit(
        counted(after.result.current.view, ['A']),
        'short',
        vi.fn()
      )
    );

    expect(server.arrivalCalls).toHaveLength(2);
    expect(server.arrivalCalls[1].body).toEqual(server.arrivalCalls[0].body);
    expect(server.view('cr-1').lines[0].items[0].arrivedQty).toBe(1);
  });

  it.each([
    ['끝났어도', 'inspect', undefined],
    ['거절됐어도', 'inspect', { status: 400 }],
    ['응답이 끊겼어도', 'short', {}],
  ] as const)(
    '작업자가 바뀐 뒤 앞 작업자의 요청이 %s 다시 남지 않는다',
    async (_, then, failure) => {
      const { server, open } = setup();
      const { result } = open({ remember: true });
      const start = result.current.view;
      const release = server.holdWrites();
      let late: Promise<SubmitResult> | undefined;
      act(() => {
        late = result.current.submit(
          counted(start, ['A', 'A', 'B']),
          then,
          vi.fn()
        );
      });
      expect(sentReturns.size).toBe(1);
      expect(arrivalsInFlight.size).toBe(1);

      forgetReturns();
      expect(sentReturns.size).toBe(0);
      arrivalsInFlight.set('cr-1', 'next-worker');
      if (failure) server.failNext({ write: 'arrivals', ...failure });
      await act(async () => {
        release();
        await late;
      });

      expect(sentReturns.size).toBe(0);
      expect([...arrivalsInFlight]).toEqual([['cr-1', 'next-worker']]);
      forgetReturns();
    }
  );
});
