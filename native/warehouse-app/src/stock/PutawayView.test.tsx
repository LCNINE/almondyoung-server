import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../core/data/httpClient';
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
import { putawayRows } from './putaway';

const BATCH = '/inbound/putaway/batch';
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

const SHELVES = ['Z-02-09', 'C-05-02', 'A-01-03'];

function server(items = start(), over: Reply = () => undefined) {
  const state = { items, usualShelfSet: true };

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

/** 칸에 찍은 것처럼 글자를 넣고 Enter 를 누른다 */
const shoot = (input: HTMLElement, code: string) => {
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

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
      await screen.findByText(
        '펜슬 화이트 8개 → Z-02-09 · 이 상품의 선반으로 기억해요'
      )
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
      await screen.findByText('펜슬 블랙 8개 → A-01-03')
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

  it('입고가 200줄을 넘는 상품은 200줄씩 나눠 넣는다', async () => {
    const many = Array.from({ length: 201 }, (_, i) =>
      item({ lineId: `l-${i}`, pendingQty: 1 })
    );
    const { calls } = renderStock(server(many).reply, { at: AT });

    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(1));
    await waitFor(() => expect(row(/화이트/)).toHaveTextContent('1개'));
    await waitFor(async () => expect(await field()).toBeEnabled());
    shoot(await field(), 'Z-02-09');
    await waitFor(() => expect(sent(calls)).toHaveLength(2));

    expect(
      sent(calls).map((c) => (c.body as { lines: unknown[] }).lines.length)
    ).toEqual([200, 1]);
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
    await screen.findByText(/펜슬 화이트 8개 → Z-02-09/);
    expect(sent(calls)).toHaveLength(2);
    expect(sent(calls)[1].body).toEqual(sent(calls)[0].body);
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
    await screen.findByText(/펜슬 화이트 8개 → Z-02-09/);
    expect(new Set(sent(calls).map((c) => c.idempotencyKey)).size).toBe(1);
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
    await screen.findByText(/펜슬 화이트 8개 → Z-02-09/);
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

describe('상품 입고 창에서 여는 적치', () => {
  const openReceive = async (reply: Reply) => {
    const view = renderStock(reply);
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
    await within(put).findByText(/이 상품의 선반으로 기억해요/);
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
});
