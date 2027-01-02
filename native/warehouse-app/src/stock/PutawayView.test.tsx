import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWarehouse } from '../app/warehouse-context';
import { ApiError, NetworkError } from '../core/data/httpClient';
import {
  useWorkRuntime,
  type WorkRuntime,
} from '../core/operations/OperationContext';
import { createOperationStore } from '../core/operations/operationStore';
import type { PutawayPendingItem } from '../domains/inbound/types';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
  type Reply,
} from './__fixtures__/renderStock';
import type { Occupant } from './occupants';
import { putawayRows } from './putaway';
import { PutawayView } from './PutawayView';
import { StationShell } from '../station/StationShell';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'windows' }));

const BATCH = '/inbound/putaway/batch';
const UNDO = '/inbound/putaway/undo';
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const item = (over: Partial<PutawayPendingItem> = {}): PutawayPendingItem => ({
  source: 'direct',
  canPutaway: true,
  putawayBlockReason: null,
  lineId: 'l-1',
  skuId: 'sku-1',
  productName: '펜슬',
  skuName: '화이트',
  skuCode: 'C-1',
  pendingQty: 5,
  originLocationId: 'zone',
  originLocationCode: 'INBOUND',
  receivedAt: ago(1),
  imageFileIds: [],
  usualLocationCode: null,
  canRememberUsual: true,
  barcode: '8801',
  ...over,
});

const start = () => [
  item(),
  item({ lineId: 'l-2', pendingQty: 3, receivedAt: ago(0) }),
  item({
    lineId: 'l-3',
    skuId: 'sku-2',
    skuName: '블랙',
    pendingQty: 8,
    source: 'purchase_order',
    usualLocationCode: 'C-05-02',
    canRememberUsual: false,
  }),
];

const SHELVES = ['Z-02-09', 'C-05-02', 'A-01-03', 'A-01-04', 'A-01-05'];

function server(items = start(), over: Reply = () => undefined) {
  const state = {
    items,
    usualShelfSet: true,
    shelves: Object.fromEntries(
      SHELVES.map((code): [string, Occupant[]] => [code, []])
    ),
  };

  const reply: Reply = async (call) => {
    const answer = await over(call);

    if (answer !== undefined) return answer;
    if (call.path.startsWith('/inbound/putaway/pending'))
      return {
        items: state.items,
        total: state.items.length,
        nextCursor: null,
        truncated: false,
      };
    if (call.path === BATCH) {
      const { lines } = call.body as { lines: { lineId: string }[] };
      const ids = lines.map((l) => l.lineId);
      state.items = state.items.filter((i) => !ids.includes(i.lineId));

      return {
        success: true,
        usualShelfSet: state.usualShelfSet,
        workLogIds: ids,
      };
    }
    if (call.path === UNDO) {
      state.items = items;

      return { success: true };
    }
    if (call.path.startsWith('/inventory/stocks/shelf-occupants')) {
      const params = new URLSearchParams(call.path.split('?')[1]);
      const locationId = params.get('locationId');
      const search = params.get('search') ?? '';

      return {
        items: Object.entries(state.shelves)
          .map(([code, products]) => ({
            locationId: `loc-${code}`,
            locationCode: code,
            products,
          }))
          .filter((s) =>
            locationId
              ? s.locationId === locationId
              : s.locationCode.includes(search)
          ),
      };
    }
    if (call.path === '/inventory/work-context')
      return { permissions: { createShelf: false } };
    if (/^\/locations\/warehouses\/[^/]+\?/.test(call.path)) {
      const term =
        new URLSearchParams(call.path.split('?')[1]).get('search') ?? '';
      const found = SHELVES.filter((code) => code.includes(term)).map(
        (code) => ({ id: `loc-${code}`, code })
      );

      return { items: found, total: found.length };
    }
    if (call.path.startsWith('/inventory/stocks/sku/'))
      return {
        summary: null,
        details: [],
        usualShelfId: null,
        usualShelfCode: null,
        canRememberUsual: true,
      };
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([
        group({
          skus: [
            sku({
              usualShelfId: null,
              usualShelfCode: null,
              canRememberUsual: true,
            }),
          ],
        }),
      ]);
    if (call.path === '/inbound/simple') return { id: 'r-1', lines: [] };

    return {};
  };

  return { state, reply };
}

const AT = '/stock/putaway';
const sent = (calls: Call[]) => calls.filter((c) => c.path === BATCH);
const field = () => screen.findByRole('combobox', { name: '넣을 선반' });
const row = (name: RegExp) =>
  within(screen.getByRole('region', { name: '적치할 물건' })).getByRole(
    'button',
    { name }
  );

const many = () => [
  ...Array.from({ length: 401 }, (_, i) =>
    item({ lineId: `m-${i}`, pendingQty: 1 })
  ),
  start()[2],
];
const sizes = (calls: Call[]) =>
  sent(calls).map((c) => (c.body as { lines: unknown[] }).lines.length);

/** 화이트 8개를 Z-02-09 에 넣는 본문 */
const wholeBody = (call: Call) => ({
  lines: [
    { lineId: 'l-1', quantity: 5 },
    { lineId: 'l-2', quantity: 3 },
  ],
  toLocationId: 'loc-Z-02-09',
  rememberAsUsual: true,
  idempotencyKey: call.idempotencyKey,
});

/** 칸에 찍은 것처럼 글자를 넣고 Enter 를 누른다 */
const shoot = (input: HTMLElement, code: string) => {
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

function gate() {
  let open = () => {};
  const wait = new Promise<void>((done) => {
    open = done;
  });

  return { wait, open: () => open() };
}

const settle = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 30)));

describe('적치할 줄', () => {
  it('바코드로 30번 찍은 상품은 한 줄 30개다', () => {
    const rows = putawayRows(
      Array.from({ length: 30 }, (_, i) =>
        item({ lineId: `l-${i}`, pendingQty: 1 })
      )
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(30);
  });

  it('들어온 곳은 가장 최근 입고를 따르고, 날짜는 한국 시간으로 센다', () => {
    const now = new Date('2026-12-22T16:00:00Z');
    const texts = (source: PutawayPendingItem['source'], receivedAt: string) =>
      putawayRows([item({ source, receivedAt })], now)[0].source;

    expect(texts('direct', '2026-12-22T14:00:00Z')).toBe('상품 입고 · 어제');
    expect(texts('purchase_order', '2026-12-22T15:30:00Z')).toBe(
      '발주 입고 · 오늘'
    );
    expect(texts('inbound_shipment', '2026-12-01T03:00:00Z')).toBe(
      '선적 상자 · 12월 1일'
    );

    const [mixed] = putawayRows(
      [
        item({
          lineId: 'new',
          source: 'inbound_shipment',
          receivedAt: '2026-12-22T15:30:00Z',
        }),
        item({ lineId: 'old', receivedAt: '2026-12-22T14:00:00Z' }),
      ],
      now
    );
    expect(mixed.source).toBe('선적 상자 · 오늘');
  });
});

describe('적치 화면', () => {
  it('상품마다 한 줄로 보이고 첫 줄을 고른 채 선반 칸에 커서를 둔다', async () => {
    renderStock(server().reply, { at: AT });

    const input = await field();
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAttribute('placeholder', '선반 바코드를 찍어 주세요');
    expect(screen.getByText('선반에 안 넣은 물건 2건')).toBeInTheDocument();
    expect(row(/화이트/)).toHaveTextContent('상품 입고 · 오늘8개없음');
    expect(row(/화이트/)).toHaveAttribute('aria-pressed', 'true');
    expect(row(/블랙/)).toHaveTextContent('발주 입고 · 어제8개C-05-02');
    expect(
      screen.getByText('처음 넣은 선반을 이 상품의 선반으로 기억해요')
    ).toBeInTheDocument();

    fireEvent.click(row(/블랙/));
    expect(
      screen.getByText('다른 선반에 넣어도 정해진 선반은 그대로예요')
    ).toBeInTheDocument();
    await waitFor(async () => expect(await field()).toHaveFocus());
  });

  it('선반을 찍으면 남은 수량을 모두 넣고 알린 뒤 다음 줄을 고른다', async () => {
    const { calls } = renderStock(server().reply, { at: AT });

    shoot(await field(), 'Z-02-09');

    expect(
      await screen.findByText('펜슬 화이트 8개를 Z-02-09에 넣었어요')
    ).toBeInTheDocument();
    expect(sent(calls)).toHaveLength(1);
    expect(sent(calls)[0].body).toEqual({
      lines: [
        { lineId: 'l-1', quantity: 5 },
        { lineId: 'l-2', quantity: 3 },
      ],
      toLocationId: 'loc-Z-02-09',
      rememberAsUsual: true,
      idempotencyKey: sent(calls)[0].idempotencyKey,
    });
    expect(screen.queryByRole('button', { name: /화이트/ })).toBeNull();
    expect(row(/블랙/)).toHaveAttribute('aria-pressed', 'true');

    const next = await field();
    await waitFor(() => expect(next).toHaveFocus());
    expect(next).toHaveValue('');
  });

  it('선반이 이미 정해진 상품은 기억하게 보내지 않고, 다 넣으면 빈 화면을 보인다', async () => {
    const { state, reply } = server([start()[2]]);
    state.usualShelfSet = false;
    const { calls } = renderStock(reply, { at: AT });

    shoot(await field(), 'A-01-03');

    expect(
      await screen.findByText('펜슬 블랙 8개를 A-01-03에 넣었어요')
    ).toBeInTheDocument();
    expect(sent(calls)[0].body).not.toHaveProperty('rememberAsUsual');
    expect(
      await screen.findByText('선반에 넣을 물건이 없어요')
    ).toBeInTheDocument();
  });

  it('칸을 떠나기만 하면 넣지 않고, 없는 선반은 알리고 넣지 않는다', async () => {
    const { calls } = renderStock(server().reply, { at: AT });
    const input = await field();

    fireEvent.change(input, { target: { value: 'Z-02-09' } });
    fireEvent.blur(input);
    expect(
      await screen.findByText('Enter 를 누르면 Z-02-09 에 넣어요')
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);

    shoot(input, 'X-99-99');
    expect(await screen.findByText(/X-99-99/)).toBeInTheDocument();
    expect(input).toBeInvalid();
    expect(sent(calls)).toEqual([]);
  });

  it('넣을 수 없는 입고는 이유를 보이고 고를 수 없다', async () => {
    renderStock(
      server([
        item({
          canPutaway: false,
          putawayBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
        }),
        start()[2],
      ]).reply,
      { at: AT }
    );

    expect(
      await screen.findByText(/입고 기록과 재고가 맞지 않아요/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /화이트/ })).toBeNull();
    expect(row(/블랙/)).toHaveAttribute('aria-pressed', 'true');
  });

  it('넣을 수 있는 입고와 막힌 입고가 섞인 상품은 한 줄이고, 막힌 수량과 까닭을 보이고 넣을 수 있는 것만 보낸다', async () => {
    const { calls } = renderStock(
      server([
        item(),
        item({
          lineId: 'l-bad',
          pendingQty: 2,
          canPutaway: false,
          putawayBlockReason: 'ORIGIN_STOCK_INCONSISTENT',
        }),
      ]).reply,
      { at: AT }
    );
    const input = await field();

    expect(screen.getByText('선반에 안 넣은 물건 1건')).toBeInTheDocument();
    expect(row(/화이트/)).toHaveTextContent(
      '2개는 넣을 수 없어요. 입고 기록과 재고가 맞지 않아요'
    );
    expect(row(/화이트/)).toHaveTextContent('5개없음');

    shoot(input, 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(1));
    expect(sent(calls)[0].body).toMatchObject({
      lines: [{ lineId: 'l-1', quantity: 5 }],
    });
  });

  it('목록이 잘리면 다음 쪽까지 읽어 합친다', async () => {
    const [a, b, c] = start();
    renderStock(
      server([], (call) => {
        if (!call.path.startsWith('/inbound/putaway/pending')) return undefined;

        return call.path.includes('cursor=next')
          ? { items: [b, c], total: 3, nextCursor: null, truncated: false }
          : { items: [a], total: 3, nextCursor: 'next', truncated: true };
      }).reply,
      { at: AT }
    );

    await screen.findByText('선반에 안 넣은 물건 2건');
    expect(row(/화이트/)).toHaveTextContent('8개');
  });

  it('입고가 200줄을 넘어도 선반을 한 번만 찍으면 묶음마다 다른 키로 끝까지 넣고 전체 수량을 알린다', async () => {
    const last = gate();
    let batches = 0;
    const { calls } = renderStock(
      server(many(), async (call) => {
        if (call.path === BATCH && ++batches === 3) await last.wait;

        return undefined;
      }).reply,
      { at: AT }
    );

    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sizes(calls)).toEqual([200, 200, 1]));
    expect(screen.queryByText(/Z-02-09에 넣었어요/)).toBeNull();

    last.open();
    expect(
      await screen.findByText('펜슬 화이트 401개를 Z-02-09에 넣었어요')
    ).toBeInTheDocument();
    expect(new Set(sent(calls).map((c) => c.idempotencyKey)).size).toBe(3);
    expect(
      new Set(
        sent(calls).map(
          (c) => (c.body as { toLocationId: string }).toLocationId
        )
      )
    ).toEqual(new Set(['loc-Z-02-09']));
    expect(row(/블랙/)).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['작업을 저장하지 않는 앱', false],
    ['작업을 저장하는 앱', true],
  ])(
    '%s: 가운데 묶음의 결과를 모르면 멈추고, 다시 확인하면 같은 묶음부터 나머지를 잇는다',
    async (_, isStored) => {
      let down = true;
      let batches = 0;
      const store = isStored
        ? createOperationStore(crypto.randomUUID())
        : undefined;
      const { calls } = renderStock(
        server(many(), (call) => {
          if (call.path !== BATCH) return undefined;

          batches += 1;
          if (batches > 1 && down) throw new NetworkError('끊김');

          return undefined;
        }).reply,
        { at: AT, store }
      );

      shoot(await field(), 'Z-02-09');
      const again = await screen.findByRole('button', { name: '다시 확인' });
      if (store)
        await waitFor(async () =>
          expect(await store.pending('worker')).toMatchObject([
            { attempts: 4, leaseExpiresAt: 0 },
          ])
        );
      else await settle();
      const stuck = sent(calls).at(-1);
      const before = sent(calls).length;
      expect(new Set(sent(calls).map((c) => c.idempotencyKey)).size).toBe(2);
      expect(screen.queryByText(/Z-02-09에 넣었어요/)).toBeNull();

      down = false;
      fireEvent.click(again);
      await screen.findByText(
        /펜슬 화이트 401개를 Z-02-09에 넣었어요/,
        {},
        { timeout: 5000 }
      );

      const after = sent(calls).slice(before);
      expect(after).toHaveLength(2);
      expect(JSON.stringify(after[0].body)).toBe(JSON.stringify(stuck?.body));
      expect(after[0].idempotencyKey).toBe(stuck?.idempotencyKey);
      expect((after[1].body as { lines: unknown[] }).lines).toHaveLength(1);
    }
  );

  it('가운데 묶음이 거절되면 멈추고 남은 수량을 보인다', async () => {
    let batches = 0;
    const { calls } = renderStock(
      server(many(), (call) => {
        if (call.path !== BATCH || ++batches !== 2) return undefined;

        throw new ApiError('막혔어요', 400, 'BAD_REQUEST');
      }).reply,
      { at: AT }
    );

    shoot(await field(), 'Z-02-09');
    expect(await screen.findByText('막혔어요')).toBeInTheDocument();
    await waitFor(() => expect(row(/화이트/)).toHaveTextContent('201개'));
    expect(row(/화이트/)).toHaveAttribute('aria-pressed', 'true');
    expect(sent(calls)).toHaveLength(2);
    expect(screen.queryByText(/Z-02-09에 넣었어요/)).toBeNull();
  });

  it('결과를 모르면 줄과 선반이 남고 같은 키와 내용으로 다시 보낸다', async () => {
    let drop = true;
    const { calls } = renderStock(
      server(start(), (call) => {
        if (call.path !== BATCH || !drop) return undefined;

        drop = false;
        throw new NetworkError('끊김');
      }).reply,
      { at: AT }
    );

    shoot(await field(), 'Z-02-09');
    const again = await screen.findByRole('button', { name: '다시 확인' });
    expect(await field()).toHaveValue('Z-02-09');
    expect(row(/화이트/)).toHaveAttribute('aria-pressed', 'true');
    expect(row(/블랙/)).toBeDisabled();

    fireEvent.click(again);
    await screen.findByText(/펜슬 화이트 8개를 Z-02-09에 넣었어요/);
    expect(sent(calls)).toHaveLength(2);
    expect(sent(calls)[0].body).toEqual(wholeBody(sent(calls)[0]));
    expect(JSON.stringify(sent(calls)[1].body)).toBe(
      JSON.stringify(sent(calls)[0].body)
    );
    expect(sent(calls)[1].idempotencyKey).toBe(sent(calls)[0].idempotencyKey);
  });

  it('작업을 저장하는 앱에서도 결과를 모르면 같은 키로 다시 확인한다', async () => {
    let down = true;
    const { calls } = renderStock(
      server(start(), (call) => {
        if (call.path === BATCH && down) throw new NetworkError('끊김');

        return undefined;
      }).reply,
      { at: AT, store: createOperationStore(crypto.randomUUID()) }
    );

    shoot(await field(), 'Z-02-09');
    const again = await screen.findByRole('button', { name: '다시 확인' });

    down = false;
    fireEvent.click(again);
    await screen.findByText(/펜슬 화이트 8개를 Z-02-09에 넣었어요/);
    expect(sent(calls).length).toBeGreaterThan(1);
    expect(sent(calls)[0].body).toEqual({
      ...wholeBody(sent(calls)[0]),
      contractVersion: 2,
    });
    expect(new Set(sent(calls).map((c) => c.idempotencyKey)).size).toBe(1);
    expect(new Set(sent(calls).map((c) => JSON.stringify(c.body))).size).toBe(
      1
    );
  });

  it('거절되면 까닭을 보이고 줄과 선반이 남아 새 키로 다시 넣을 수 있다', async () => {
    let refuse = true;
    const { calls } = renderStock(
      server(start(), (call) => {
        if (call.path !== BATCH || !refuse) return undefined;

        refuse = false;
        throw new ApiError(
          '같은 상품만 한 번에 적치할 수 있어요',
          400,
          'BAD_REQUEST'
        );
      }).reply,
      { at: AT }
    );

    shoot(await field(), 'Z-02-09');
    expect(
      await screen.findByText('같은 상품만 한 번에 적치할 수 있어요')
    ).toBeInTheDocument();
    const input = await field();
    expect(input).toHaveValue('Z-02-09');

    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText(/펜슬 화이트 8개를 Z-02-09에 넣었어요/);
    expect(sent(calls)[1].idempotencyKey).not.toBe(
      sent(calls)[0].idempotencyKey
    );
  });

  it('첫 화면에서 열면 처음 화면만 있고 Esc 로 돌아간다', async () => {
    const { router } = renderStock(server().reply, { at: AT });
    await field();

    expect(screen.getByRole('button', { name: /처음 화면/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /상품 입고로/ })).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('같은 선반을 두 번 읽었을 때', () => {
  const NOTICE =
    '방금 넣은 선반이에요. 이 상품도 Z-02-09에 넣으려면 한 번 더 찍어 주세요';
  const BASE = new Date('2026-12-23T03:00:00Z').getTime();
  const passTo = (ms: number) => vi.setSystemTime(BASE + ms);

  afterEach(() => void vi.useRealTimers());

  const putFirst = async (over?: Reply) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    passTo(0);
    const view = renderStock(server(start(), over).reply, { at: AT });
    shoot(await field(), 'Z-02-09');
    await waitFor(() =>
      expect(row(/블랙/)).toHaveAttribute('aria-pressed', 'true')
    );
    await waitFor(async () => expect(await field()).toBeEnabled());

    return view;
  };

  it('넘어간 뒤 3초 안에 같은 선반이 들어오면 넣지 않고 칸을 비우고 묻고, 700ms 뒤 다시 찍으면 넣는다', async () => {
    const { calls } = await putFirst();

    passTo(300);
    shoot(await field(), 'Z-02-09');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(await field()).toHaveValue('');

    passTo(900);
    shoot(await field(), 'Z-02-09');
    await waitFor(async () => expect(await field()).toHaveValue(''));
    await settle();
    expect(sent(calls)).toHaveLength(1);

    passTo(1100);
    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(2));
  });

  /** 앞서 찾은 선반을 지워 다시 찾게 한다 */
  const forget = ({ queryClient }: Awaited<ReturnType<typeof putFirst>>) =>
    queryClient.removeQueries({
      predicate: (q) => /Z-?02-?09/.test(JSON.stringify(q.queryKey)),
    });

  it('찾는 데 오래 걸려도 찍은 때로 센다', async () => {
    const slow = gate();
    let isSlow = false;
    const view = await putFirst(async (call) => {
      if (isSlow && call.path.startsWith('/locations/')) await slow.wait;

      return undefined;
    });

    isSlow = true;
    forget(view);
    passTo(500);
    shoot(await field(), 'z0209');
    expect(screen.queryByText(NOTICE)).toBeNull();
    passTo(9000);
    slow.open();

    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(sent(view.calls)).toHaveLength(1);
  });

  /** 선반을 찾는 동안 칸에서 다른 키와 마우스를 누른다 */
  const fidget = (input: HTMLElement) => {
    fireEvent.keyDown(input, { key: 'Shift' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.mouseDown(input);
  };

  it('찾는 동안 누른 다른 키와 마우스는 찍은 때를 바꾸지 않는다', async () => {
    let slow = gate();
    let isSlow = false;
    const view = await putFirst(async (call) => {
      if (isSlow && call.path.startsWith('/locations/')) await slow.wait;

      return undefined;
    });
    const { calls } = view;
    isSlow = true;
    forget(view);

    passTo(2900);
    shoot(await field(), 'z0209');
    passTo(3100);
    fidget(await field());
    expect(screen.queryByText(NOTICE)).toBeNull();
    slow.open();
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(sent(calls)).toHaveLength(1);

    slow = gate();
    forget(view);
    passTo(3700);
    shoot(await field(), 'z0209');
    passTo(3900);
    fidget(await field());
    expect(await field()).toHaveValue('z0209');
    slow.open();
    await waitFor(async () => expect(await field()).toHaveValue(''));
    await settle();
    expect(sent(calls)).toHaveLength(1);
  });

  it('다른 선반이 거절돼도 방금 넣은 선반을 기억해 다시 묻는다', async () => {
    let batches = 0;
    const { calls } = await putFirst((call) => {
      if (call.path !== BATCH || ++batches !== 2) return undefined;

      throw new ApiError('막혔어요', 400, 'BAD_REQUEST');
    });

    passTo(300);
    shoot(await field(), 'Z-02-09');
    await screen.findByText(NOTICE);

    passTo(1000);
    shoot(await field(), 'A-01-03');
    await screen.findByText('막혔어요');
    await waitFor(async () => expect(await field()).toBeEnabled());

    passTo(1800);
    shoot(await field(), 'Z-02-09');
    await waitFor(async () => expect(await field()).toHaveValue(''));
    await settle();
    expect(sent(calls)).toHaveLength(2);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('다른 선반이거나 3초가 지났으면 바로 넣는다', async () => {
    const other = await putFirst();
    shoot(await field(), 'A-01-03');
    await waitFor(() => expect(sent(other.calls)).toHaveLength(2));

    cleanup();
    const late = await putFirst();
    passTo(3000);
    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(late.calls)).toHaveLength(2));
  });

  it('사람이 줄을 직접 고르면 묻지 않는다', async () => {
    const { calls } = await putFirst();

    fireEvent.click(row(/블랙/));
    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(2));
  });

  it('보내는 중에 들어온 두 번째 읽기는 넘어간 칸에 남지 않고 저장되지도 않는다', async () => {
    const user = userEvent.setup();
    const slow = gate();
    const { calls } = renderStock(
      server(start(), async (call) => {
        if (call.path === BATCH) await slow.wait;

        return undefined;
      }).reply,
      { at: AT }
    );
    const input = await field();
    shoot(input, 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(1));
    await waitFor(() => expect(input).toBeDisabled());

    await user.keyboard('Z-02-09{Enter}');
    slow.open();

    await waitFor(() =>
      expect(row(/블랙/)).toHaveAttribute('aria-pressed', 'true')
    );
    await waitFor(async () => expect(await field()).toBeEnabled());
    await settle();
    expect(await field()).toHaveValue('');
    expect(sent(calls)).toHaveLength(1);
  });
});

describe('다른 상품이 있는 선반에 넣을 때', () => {
  const occupant = (over: Partial<Occupant> = {}): Occupant => ({
    skuId: 'old-1',
    skuName: '글루',
    productName: null,
    quantity: 12,
    isUsual: true,
    ...over,
  });
  const open = async (others: Occupant[], over?: Reply) => {
    const made = server(start(), over);
    made.state.shelves['A-01-03'] = others;
    const view = renderStock(made.reply, { at: AT });

    shoot(await field(), 'A-01-03');

    return { ...view, state: made.state };
  };
  const button = (name: string) => screen.findByRole('button', { name });
  const target = () => screen.findByRole('combobox', { name: '옮길 선반' });

  it('원래 상품을 새 선반으로 옮기고 넣은 뒤, 되돌리면 적치할 물건으로 돌아온다', async () => {
    const { calls } = await open([occupant()]);

    expect(
      await screen.findByText('A-01-03에 다른 상품이 있어요')
    ).toBeInTheDocument();
    expect(sent(calls)).toEqual([]);

    fireEvent.click(await button('원래 상품을 옮기고 넣기'));
    const input = await target();
    await waitFor(() => expect(input).toHaveFocus());
    expect(await screen.findByText('지금 선반')).toBeInTheDocument();
    expect(await button('옮기고 넣기')).toBeDisabled();

    shoot(input, 'A-01-04');
    expect(
      await screen.findByText('정해진 선반도 같이 바뀌어요')
    ).toBeInTheDocument();
    fireEvent.click(await button('옮기고 넣기'));

    expect(
      await screen.findByText('펜슬 화이트 8개를 A-01-03에 넣었어요')
    ).toBeInTheDocument();
    expect(
      screen.getByText('글루 12개는 A-01-04 선반으로 옮겼어요')
    ).toBeInTheDocument();
    expect(sent(calls)[0].body).toMatchObject({
      toLocationId: 'loc-A-01-03',
      displaced: [
        { skuId: 'old-1', toLocationId: 'loc-A-01-04', quantity: 12 },
      ],
    });

    fireEvent.click(await button('되돌리기'));

    expect(await screen.findByText('되돌렸어요')).toBeInTheDocument();
    expect(calls.find((c) => c.path === UNDO)?.body).toMatchObject({
      putawayKeys: [sent(calls)[0].idempotencyKey],
    });
    await waitFor(() =>
      expect(row(/화이트/)).toHaveAttribute('aria-pressed', 'true')
    );
  });

  it('여러 상품은 하나씩 묻고, 앞에서 고른 선반과 다른 상품이 있는 선반은 고를 수 없다', async () => {
    const { calls, state } = await open([
      occupant(),
      occupant({ skuId: 'old-2', skuName: '핀셋', quantity: 0 }),
    ]);
    state.shelves['C-05-02'] = [occupant({ skuId: 'x', skuName: '솔' })];
    fireEvent.click(await button('원래 상품을 옮기고 넣기'));

    shoot(await target(), 'C-05-02');
    await waitFor(() => {
      const input = screen.getByRole<HTMLInputElement>('combobox', {
        name: '옮길 선반',
      });
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 7]);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'C-05-02에도 다른 상품이 있어요. 빈 선반을 찍어 주세요'
    );
    shoot(await target(), 'A-01-04');
    await screen.findByText('정해진 선반도 같이 바뀌어요');
    fireEvent.click(await button('다음 상품'));

    expect(await screen.findByText('2개 중 2번째')).toBeInTheDocument();
    shoot(await target(), 'A-01-04');
    expect(await screen.findByRole('alert')).toHaveTextContent('A-01-04에도');
    shoot(await target(), 'A-01-05');
    await screen.findByText('정해진 선반도 같이 바뀌어요');
    fireEvent.click(await button('옮기고 넣기'));

    await screen.findByText('핀셋 자리는 A-01-05 선반으로 바꿨어요');
    expect(sent(calls)[0].body).toMatchObject({
      displaced: [{ skuId: 'old-1' }, { skuId: 'old-2', quantity: 0 }],
    });
  });

  it('같이 넣으면 원래 상품은 그대로 두고, 다른 선반을 고르면 넣지 않고 칸을 비운다', async () => {
    const { calls } = await open([occupant({ quantity: 0 })]);

    expect(
      await screen.findByText('A-01-03에 자리를 정해 둔 상품이 있어요')
    ).toBeInTheDocument();
    fireEvent.click(await button('다른 선반에 넣기'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const input = await field();
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('');
    expect(sent(calls)).toEqual([]);

    shoot(input, 'A-01-03');
    fireEvent.click(await button('같이 넣기'));
    await screen.findByText('펜슬 화이트 8개를 A-01-03에 넣었어요');
    expect(sent(calls)[0].body).not.toHaveProperty('displaced');
  });

  it('그 사이 수량이 달라졌으면 넣지 않고 새 수량으로 다시 묻는다', async () => {
    const { state } = await open([occupant()], (call) => {
      if (call.path !== BATCH) return undefined;

      state.shelves['A-01-03'] = [occupant({ quantity: 10 })];
      throw new ApiError(
        'POST → 409',
        409,
        'CONFLICT',
        undefined,
        undefined,
        undefined,
        '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요'
      );
    });
    fireEvent.click(await button('원래 상품을 옮기고 넣기'));
    shoot(await target(), 'A-01-04');
    await screen.findByText('정해진 선반도 같이 바뀌어요');
    fireEvent.click(await button('옮기고 넣기'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요'
    );
    expect(screen.getByText('지금 A-01-03에 10개 있어요')).toBeInTheDocument();
  });

  it('나눠 넣다 거절되면 들어간 만큼 알리고, 되돌리기는 들어간 묶음만 되돌린다', async () => {
    const lines = Array.from({ length: 201 }, (_, i) =>
      item({ lineId: `m${i}`, pendingQty: 1 })
    );
    let puts = 0;
    const made = server(lines, (call) => {
      if (call.path !== BATCH) return undefined;

      puts += 1;

      if (puts === 1) return undefined;

      throw new ApiError('POST → 409', 409, 'CONFLICT');
    });
    const { calls } = renderStock(made.reply, { at: AT });

    shoot(await field(), 'A-01-03');
    expect(
      await screen.findByText('펜슬 화이트 200개까지만 A-01-03에 들어갔어요')
    ).toBeInTheDocument();

    fireEvent.click(await button('되돌리기'));
    await screen.findByText('되돌렸어요');
    expect(calls.find((c) => c.path === UNDO)?.body).toMatchObject({
      putawayKeys: [sent(calls)[0].idempotencyKey],
    });
  });

  it('이 상품의 정해진 선반이면 묻지 않고 바로 넣는다', async () => {
    const { state, reply } = server([start()[2]]);
    state.shelves['C-05-02'] = [
      occupant(),
      occupant({ skuId: 'sku-2', skuName: '블랙', quantity: 0 }),
    ];
    renderStock(reply, { at: AT });

    shoot(await field(), 'C-05-02');

    expect(
      await screen.findByText('펜슬 블랙 8개를 C-05-02에 넣었어요')
    ).toBeInTheDocument();
  });
});

describe('앱을 다시 켠 뒤 남은 적치', () => {
  it.each(['queued', 'sending'] as const)(
    '첫 시도가 %s 로 남아도 다시 확인으로 같은 내용을 보내 푼다',
    async (status) => {
      const store = createOperationStore(crypto.randomUUID());
      const bodyJson = JSON.stringify({
        ...wholeBody({ path: BATCH, idempotencyKey: 'old' }),
        contractVersion: 2,
      });
      await store.begin({
        id: 'old',
        scope: 'worker',
        resource: BATCH,
        method: 'POST',
        path: BATCH,
        bodyJson,
        createdAt: Date.now(),
        summary: '펜슬 화이트 ×8',
      });
      if (status === 'sending') await store.finish('old', 'sending');

      let runtime: WorkRuntime | null = null;
      const Take = () => {
        runtime = useWorkRuntime();

        return null;
      };
      const { calls } = renderStock(server().reply, {
        at: AT,
        store,
        beside: <Take />,
      });
      await field();
      // 앱은 켜질 때 저장된 작업을 읽는다. sending 은 다른 창이 맡고 있을 수 있어 그대로 남기도 한다.
      await act(async () => {
        await runtime?.runner.recheck([]);
      });

      expect((await store.get('old'))?.status).toBe(status);
      fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));
      await waitFor(() => expect(sent(calls)).toHaveLength(1));
      expect(JSON.stringify(sent(calls)[0].body)).toBe(bodyJson);
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull()
      );
      await waitFor(() => expect(row(/블랙/)).toBeEnabled());
    }
  );
});

describe('상품 입고 창에서 여는 적치', () => {
  const openReceive = async (
    reply: Reply,
    opts?: Parameters<typeof renderStock>[1]
  ) => {
    const view = renderStock(reply, opts);
    await screen.findByText('화이트');
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '입고' }
      )
    );
    const box = await screen.findByRole('dialog', { name: '상품 입고' });

    return { ...view, box };
  };

  it('입고존에 남긴 알림의 단추를 누르면 그 상품을 고른 채 열리고, 돌아오면 하던 입력이 남는다', async () => {
    const user = userEvent.setup();
    const { calls, box } = await openReceive(server(start().reverse()).reply);
    const qty = within(box).getByLabelText('화이트 입고수량');

    await user.type(qty, '5');
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    const action = await within(box).findByRole('button', {
      name: '지금 선반에 넣기',
    });
    expect(action).not.toHaveFocus();

    // 커서가 칸을 벗어난 채 찍힌 바코드의 Enter
    qty.blur();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog', { name: '적치' })).toBeNull();

    await user.type(within(box).getByLabelText('작업메모'), '봄 물건');
    await user.click(action);

    const put = await screen.findByRole('dialog', { name: '적치' });
    await waitFor(() =>
      expect(
        within(put).getByRole('button', { name: /화이트/ })
      ).toHaveAttribute('aria-pressed', 'true')
    );
    expect(box.closest('[inert]')).not.toBeNull();
    expect(within(put).queryByRole('button', { name: /처음 화면/ })).toBeNull();

    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(1));
    await within(put).findByText(/Z-02-09에 넣었어요/);
    fireEvent.click(within(put).getByRole('button', { name: /상품 입고로/ }));

    expect(screen.queryByRole('dialog', { name: '적치' })).toBeNull();
    expect(box.closest('[inert]')).toBeNull();
    expect(within(box).getByLabelText('작업메모')).toHaveValue('봄 물건');
  });

  it('적치 단추로 열고 Esc 를 누르면 적치만 닫힌다', async () => {
    const { box } = await openReceive(server().reply);

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '7' },
    });
    fireEvent.click(
      await within(box).findByRole('button', { name: '적치 2건' })
    );
    await screen.findByRole('dialog', { name: '적치' });

    act(() => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(screen.queryByRole('dialog', { name: '적치' })).toBeNull();
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('7');
  });

  it('적치 창이 떠 있으면 위 메뉴와 창고 고르기를 포함한 뒤쪽 전체가 막힌다', async () => {
    const { box } = await openReceive(server().reply);
    const menu = screen.getByRole('navigation', { name: '재고관리 메뉴' });
    const picker = screen.getByLabelText('창고 바꾸기');

    fireEvent.click(
      await within(box).findByRole('button', { name: '적치 2건' })
    );
    const put = await screen.findByRole('dialog', { name: '적치' });
    expect(menu.closest('[inert]')).not.toBeNull();
    expect(picker.closest('[inert]')).not.toBeNull();
    expect(put.closest('[inert]')).toBeNull();

    fireEvent.click(within(put).getByRole('button', { name: /상품 입고로/ }));
    expect(menu.closest('[inert]')).toBeNull();
    expect(picker.closest('[inert]')).toBeNull();
  });

  it('결과를 모르는 적치가 있어도 전체 안내가 열린 창의 입력을 버리는 이동 단추를 내지 않고, 그 상품은 결과를 알 때까지 입고하지 않는다', async () => {
    let down = true;
    const { calls, box } = await openReceive(
      server(start(), (call) => {
        if (call.path === BATCH && down) throw new NetworkError('끊김');

        return undefined;
      }).reply,
      { store: createOperationStore(crypto.randomUUID()), boundary: true }
    );
    const qty = within(box).getByLabelText('화이트 입고수량');
    fireEvent.change(qty, { target: { value: '7' } });
    fireEvent.click(
      await within(box).findByRole('button', { name: '적치 2건' })
    );
    const put = await screen.findByRole('dialog', { name: '적치' });
    shoot(await field(), 'Z-02-09');
    await within(put).findByRole('button', { name: '다시 확인' });
    await screen.findByText(/처리 여부를 확인하고 있어요/);
    expect(screen.queryByRole('button', { name: /화면으로 가기/ })).toBeNull();

    fireEvent.click(within(put).getByRole('button', { name: /상품 입고로/ }));
    expect(screen.queryByRole('dialog', { name: '적치' })).toBeNull();
    expect(screen.queryByRole('button', { name: /화면으로 가기/ })).toBeNull();
    expect(qty).toHaveValue('7');

    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    expect(
      await within(box).findByText(/결과를 아직 몰라 입고하지 않았어요/)
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/inbound/simple')).toEqual([]);

    down = false;
    fireEvent.click(screen.getByRole('button', { name: '처리 내역 확인' }));
    await waitFor(() =>
      expect(screen.queryByText(/처리 여부를 확인하고 있어요/)).toBeNull()
    );
    await settle();
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/inbound/simple')).toHaveLength(1)
    );
  });

  it('열린 창이 없으면 전체 안내에서 적치 화면으로 갈 수 있다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'worker',
      resource: BATCH,
      method: 'POST',
      path: BATCH,
      bodyJson: '{}',
      createdAt: Date.now(),
    });
    await store.finish('old', 'uncertain');
    const { router } = renderStock(server().reply, { store, boundary: true });

    fireEvent.click(
      await screen.findByRole('button', { name: '작업 화면으로 가기' })
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(AT));
  });

  it('적치가 거절되면 그 상품을 다시 입고할 수 있다', async () => {
    const { calls, box } = await openReceive(
      server(start(), (call) => {
        if (call.path !== BATCH) return undefined;

        throw new ApiError('막혔어요', 400, 'BAD_REQUEST');
      }).reply
    );
    fireEvent.click(
      await within(box).findByRole('button', { name: '적치 2건' })
    );
    const put = await screen.findByRole('dialog', { name: '적치' });
    shoot(await field(), 'Z-02-09');
    await within(put).findByText('막혔어요');
    fireEvent.click(within(put).getByRole('button', { name: /상품 입고로/ }));

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '1' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/inbound/simple')).toHaveLength(1)
    );
  });

  it.each([
    ['작업대', false],
    ['모바일', true],
  ])(
    '%s 겉 화면의 메뉴와 설정도 적치 창이 떠 있는 동안 막히고, 전체 안내의 확인은 눌린다',
    async (_, mobile) => {
      let down = true;
      const { box, router } = await openReceive(
        server(start(), (call) => {
          if (call.path === BATCH && down) throw new NetworkError('끊김');

          return undefined;
        }).reply,
        {
          store: createOperationStore(crypto.randomUUID()),
          boundary: true,
          shell: <StationShell sink={null} mobile={mobile} />,
        }
      );
      const menu = screen.getByRole('navigation', { name: '작업' });
      const settings = screen.getByRole('button', {
        name: mobile ? '설정' : /내 계정$/,
      });
      fireEvent.click(settings);
      await screen.findByRole('dialog', { name: '계정과 창고' });

      fireEvent.click(
        await within(box).findByRole('button', { name: '적치 2건' })
      );
      const put = await screen.findByRole('dialog', { name: '적치' });
      expect(menu.closest('[inert]')).not.toBeNull();
      expect(settings.closest('[inert]')).not.toBeNull();
      expect(screen.queryByRole('dialog', { name: '계정과 창고' })).toBeNull();
      expect(put.closest('[inert]')).toBeNull();

      fireEvent.keyDown(window, { key: 'F2' });
      expect(router.state.location.pathname).toBe('/stock');

      shoot(await field(), 'Z-02-09');
      const check = await screen.findByRole(
        'button',
        { name: '처리 내역 확인' },
        { timeout: 5000 }
      );
      expect(check.closest('[inert]')).toBeNull();
      down = false;
      fireEvent.click(check);
      await within(put).findByText(/펜슬 화이트 8개를 Z-02-09에 넣었어요/);

      fireEvent.click(within(put).getByRole('button', { name: /상품 입고로/ }));
      expect(menu.closest('[inert]')).toBeNull();
      expect(settings.closest('[inert]')).toBeNull();
    }
  );

  it('묶음 사이에 앱의 창고가 바뀌면 멈추고 남은 수량을 보인다', async () => {
    let change = () => {};
    const Take = () => {
      const { setWarehouse } = useWarehouse();
      change = () => setWarehouse({ id: 'w-2', name: '둘째 창고' });

      return null;
    };
    const slow = gate();
    const { calls, box } = await openReceive(
      server(many(), async (call) => {
        if (call.path === BATCH) await slow.wait;

        return undefined;
      }).reply,
      { beside: <Take /> }
    );
    fireEvent.click(
      await within(box).findByRole('button', { name: '적치 2건' })
    );
    const put = await screen.findByRole('dialog', { name: '적치' });
    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sizes(calls)).toEqual([200]));

    act(() => change());
    slow.open();
    expect(
      await within(put).findByText(
        '작업 창고가 바뀌어 멈췄어요. 남은 수량은 201개예요. 적치를 닫고 다시 열어 주세요'
      )
    ).toBeInTheDocument();
    expect(row(/화이트/)).toHaveTextContent('201개');

    shoot(await field(), 'Z-02-09');
    await settle();
    expect(sizes(calls)).toEqual([200]);
  });

  it('앱의 창고와 다른 창고로 연 적치는 끝까지 넣는다', async () => {
    const { calls } = renderStock(server(many()).reply, {
      shell: (
        <PutawayView
          warehouseId="w-2"
          back={{ label: '인쇄대기 목록으로', run: () => {} }}
        />
      ),
    });

    shoot(await field(), 'Z-02-09');
    await screen.findByText(/펜슬 화이트 401개를 Z-02-09에 넣었어요/);
    expect(sizes(calls)).toEqual([200, 200, 1]);
  });

  describe('앱을 다시 켠 뒤 남은 적치가 있을 때', () => {
    const simple = (calls: Call[]) =>
      calls.filter((c) => c.path === '/inbound/simple');

    const openWithOld = async () => {
      const store = createOperationStore(crypto.randomUUID());
      await store.begin({
        id: 'old',
        scope: 'worker',
        resource: BATCH,
        method: 'POST',
        path: BATCH,
        bodyJson: JSON.stringify({
          ...wholeBody({ path: BATCH, idempotencyKey: 'old' }),
          contractVersion: 2,
        }),
        createdAt: Date.now(),
        summary: '펜슬 화이트 ×8',
      });
      await store.finish('old', 'uncertain');

      let isPut = false;
      const view = await openReceive(
        server(start(), (call) => {
          if (call.path === BATCH) isPut = true;
          if (isPut && call.path.startsWith('/inventory/stocks/sku/'))
            return {
              summary: null,
              details: [],
              usualShelfId: 'loc-Z-02-09',
              usualShelfCode: 'Z-02-09',
              canRememberUsual: false,
            };

          return undefined;
        }).reply,
        { store, boundary: true }
      );
      await screen.findByText(/처리 여부를 확인하고 있어요|확인하지 못/);
      fireEvent.change(within(view.box).getByLabelText('화이트 입고수량'), {
        target: { value: '7' },
      });

      return view;
    };

    const receive = (box: HTMLElement) =>
      fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    it.each([
      ['적치 창의 다시 확인', true],
      ['전체 안내의 처리 내역 확인', false],
    ])(
      '%s 으로 풀릴 때까지 입고하지 않고, 풀리면 새로 정해진 선반으로 입고한다',
      async (_, isInPutaway) => {
        const { calls, box } = await openWithOld();

        receive(box);
        await within(box).findByText(/결과를 아직 몰라 입고하지 않았어요/);
        expect(simple(calls)).toEqual([]);

        if (isInPutaway) {
          fireEvent.click(
            await within(box).findByRole('button', { name: '적치 2건' })
          );
          const put = await screen.findByRole('dialog', { name: '적치' });
          fireEvent.click(
            await within(put).findByRole('button', { name: '다시 확인' })
          );
          await waitFor(() =>
            expect(
              within(put).queryByRole('button', { name: '다시 확인' })
            ).toBeNull()
          );
          fireEvent.click(
            within(put).getByRole('button', { name: /상품 입고로/ })
          );
        } else
          fireEvent.click(
            screen.getByRole('button', { name: '처리 내역 확인' })
          );

        await waitFor(() =>
          expect(within(box).getByLabelText(/화이트 위치/)).toHaveValue(
            'Z-02-09'
          )
        );
        receive(box);
        await waitFor(() => expect(simple(calls)).toHaveLength(1));
        expect(sent(calls)).toHaveLength(1);
        expect(JSON.stringify(simple(calls)[0].body)).toContain('loc-Z-02-09');
      }
    );

    it('풀리기 전에 찾아 둔 다른 상품을 풀린 뒤 골라도 새로 정해진 선반을 읽는다', async () => {
      const { box } = await openWithOld();
      fireEvent.change(within(box).getByLabelText('상품명'), {
        target: { value: '펜슬' },
      });
      fireEvent.keyDown(within(box).getByLabelText('상품명'), { key: 'Enter' });
      const found = await within(box).findByRole('button', {
        name: /프로 엣지 반영구 디자인 펜슬/,
      });

      fireEvent.click(screen.getByRole('button', { name: '처리 내역 확인' }));
      const shelf = () => within(box).getByLabelText('화이트 위치');
      await waitFor(() => expect(shelf()).toHaveValue('Z-02-09'));

      fireEvent.click(found);
      expect(shelf()).toHaveValue('');
      await waitFor(() => expect(shelf()).toHaveValue('Z-02-09'));
    });
  });
});
