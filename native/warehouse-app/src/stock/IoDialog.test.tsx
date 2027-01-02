import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { useWarehouse } from '../app/warehouse-context';
import { ApiError, NetworkError } from '../core/data/httpClient';
import {
  useWorkRuntime,
  type WorkRuntime,
} from '../core/operations/OperationContext';
import { createOperationStore } from '../core/operations/operationStore';
import {
  group,
  page,
  renderStock,
  sku,
  stationPrefs,
  type Call,
  type Reply,
} from './__fixtures__/renderStock';
import { IO_LABEL_QUEUE_KEY } from './IoDialog';
import type { StockSku } from './types';

const twoOptions = group({
  skus: [
    sku({ barcodes: ['10440720001', '8801'] }),
    sku({ skuId: 'sku-2', skuName: '블랙', skuCode: 'C-2', onHandQuantity: 4 }),
  ],
});

const reply = (call: Call) => {
  if (call.path.startsWith('/inventory/stocks/summary/by-group'))
    return page([twoOptions]);
  if (call.path.startsWith('/inventory/skus?barcode=8801'))
    return [
      {
        id: 'sku-1',
        code: 'C-1',
        name: '화이트',
        currentStock: 3,
        safetyStock: 0,
      },
    ];
  if (call.path.startsWith('/inventory/skus?barcode=BOX'))
    return [
      {
        id: 'sku-1',
        code: 'C-1',
        name: '화이트',
        currentStock: 3,
        safetyStock: 0,
        barcodes: [{ barcode: 'BOX', packingUnit: 20 }],
      },
    ];
  if (call.path === '/inventory/stocks/sku/sku-2/warehouse/w-1')
    return {
      summary: null,
      details: [
        {
          locationId: 'loc-b',
          locationCode: 'B',
          stockState: 'ON_HAND',
          quantity: 4,
        },
      ],
    };
  if (call.path.startsWith('/inventory/skus?barcode=')) return [];
  if (call.path.startsWith('/locations/warehouses/'))
    return { items: [], total: 0 };
  if (/^\/inventory\/stocks\/sku\/sku-1\/warehouse\/w-1$/.test(call.path))
    return {
      summary: null,
      usualShelfId: 'loc-d',
      usualShelfCode: 'D-04-12',
      details: [
        {
          locationId: 'loc-a',
          locationCode: 'A',
          stockState: 'ON_HAND',
          quantity: 3,
        },
      ],
    };
  if (call.path === '/inventory/warehouses')
    return [{ id: 'w-1', name: '부천 물류창고', location: null }];

  return {};
};

async function open(
  button: '입고' | '출고',
  opts: { reply?: Reply } & NonNullable<Parameters<typeof renderStock>[1]> = {}
) {
  const { reply: answer = reply, ...rest } = opts;
  const view = renderStock(answer, rest);
  await screen.findByText('화이트');
  fireEvent.click(
    within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
      'button',
      { name: button }
    )
  );

  return {
    ...view,
    box: await screen.findByRole('dialog', { name: `상품 ${button}` }),
  };
}

const posts = (calls: Call[], path: string) =>
  calls.filter((c) => c.method === 'POST' && c.path === path);

describe('2-③ 상품 입고·출고 창', () => {
  it('개별입고: 수량을 넣은 옵션만 입고하고 결과를 알려 준다', async () => {
    const { calls, box } = await open('입고');

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.change(within(box).getByLabelText('작업메모'), {
      target: { value: '샘플' },
    });
    expect(within(box).getByText('5')).toBeInTheDocument();
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    expect(
      await within(box).findByText('화이트 2개 → D-04-12')
    ).toBeInTheDocument();
    const [inbound] = posts(calls, '/inbound/simple');
    expect(inbound.body).toMatchObject({
      warehouseId: 'w-1',
      items: [
        { skuId: 'sku-1', quantity: 2, locationId: 'loc-d', memo: '샘플' },
      ],
    });
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('');
  });

  it('수량칸에 바코드가 찍히면 저장하지 않는다', async () => {
    const { calls, box } = await open('입고');

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '88012345' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    await waitFor(() =>
      expect(within(box).getByRole('status')).toHaveTextContent(
        '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요'
      )
    );
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('수량 없이 입고하면 수량을 넣어 달라고 한다', async () => {
    const { box } = await open('입고');

    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    await waitFor(() =>
      expect(within(box).getByRole('status')).toHaveTextContent(
        '입고수량을 넣어 주세요'
      )
    );
  });

  it('출고: 재고보다 많이 빼면 막고, 맞으면 그 위치에서 뺀다', async () => {
    const { calls, box } = await open('출고');
    const input = within(box).getByLabelText('화이트 출고수량');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '화이트 재고가 3개뿐이에요'
    );

    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));

    expect(await within(box).findByText('화이트 2개')).toBeInTheDocument();
    expect(posts(calls, '/inventory/stocks/adjust')[0].body).toMatchObject({
      skuId: 'sku-1',
      locationId: 'loc-a',
      delta: -2,
      reason: '출고',
    });
  });

  it('바코드입고: 찍을 때마다 정한 수량만큼 입고한다', async () => {
    const { calls, box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    fireEvent.change(within(box).getByLabelText('수량'), {
      target: { value: '3' },
    });
    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });

    expect(
      await within(box).findByText('화이트 3개 → D-04-12')
    ).toBeInTheDocument();
    expect(posts(calls, '/inbound/simple')[0].body).toMatchObject({
      items: [{ skuId: 'sku-1', quantity: 3 }],
    });
    expect(bar).toHaveValue('');
  });

  it('바코드입고: 모르는 바코드는 알려 준다', async () => {
    const { box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: '999' } });
    fireEvent.keyDown(bar, { key: 'Enter' });

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '등록되지 않은 바코드예요 999'
    );
  });

  it('왼쪽 메뉴의 상품 입고는 빈 창을 열고 상품을 찾아 고른다', async () => {
    const { calls } = renderStock(reply);
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '상품 입고' }));
    const box = await screen.findByRole('dialog', { name: '상품 입고' });
    expect(within(box).getByText('상품명을 검색해 주세요')).toBeInTheDocument();

    fireEvent.change(within(box).getByLabelText('상품명'), {
      target: { value: '펜슬' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '상품검색' }));
    fireEvent.click(
      await within(box).findByRole('button', {
        name: '프로 엣지 반영구 디자인 펜슬',
      })
    );

    expect(within(box).getByLabelText('화이트 입고수량')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        calls.some((c) => c.path.includes('search=%ED%8E%9C%EC%8A%AC'))
      ).toBe(true)
    );
  });

  it('지원하지 않는 칸은 꺼져 있고 Esc 로 창만 닫힌다', async () => {
    const { box, router } = await open('입고');

    for (const label of ['차수', '작업처리여부'])
      expect(within(box).getByLabelText(label)).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull()
    );
    expect(router.state.location.pathname).toBe('/stock');
  });

  it('바코드입고: 박스 바코드는 포장단위만큼 곱해 입고한다', async () => {
    const { calls, box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: 'BOX' } });
    fireEvent.keyDown(bar, { key: 'Enter' });

    expect(
      await within(box).findByText('화이트 20개 → D-04-12')
    ).toBeInTheDocument();
    expect(posts(calls, '/inbound/simple')[0].body).toMatchObject({
      items: [{ skuId: 'sku-1', quantity: 20 }],
    });
  });

  it('출고: 일부만 빠지고 실패하면 빠진 옵션은 다시 빼지 않는다', async () => {
    let refuse = true;
    const view = renderStock((call) => {
      if (
        call.path === '/inventory/stocks/adjust' &&
        (call.body as { skuId: string }).skuId === 'sku-2' &&
        refuse
      )
        throw new Error('down');

      return reply(call);
    });
    await screen.findByText('화이트');
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '출고' }
      )
    );
    const box = await screen.findByRole('dialog', { name: '상품 출고' });

    fireEvent.change(within(box).getByLabelText('화이트 출고수량'), {
      target: { value: '2' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 출고수량'), {
      target: { value: '1' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await within(box).findByRole('alert');
    expect(within(box).getByLabelText('화이트 출고수량')).toHaveValue('');

    refuse = false;
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await within(box).findByText('블랙 1개');
    const sku1 = posts(view.calls, '/inventory/stocks/adjust').filter(
      (c) => (c.body as { skuId: string }).skuId === 'sku-1'
    );
    expect(sku1).toHaveLength(1);
  });

  it('입고하면 창의 현재재고가 바로 늘어난다', async () => {
    const { box } = await open('입고');

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByText('화이트 2개 → D-04-12');

    expect(within(box).getAllByText('5 개').length).toBeGreaterThan(0);
  });

  it('개별입고는 인쇄대기 추가가 처음부터 켜져 있고 입고 수량만큼 입고됨으로 쌓는다', async () => {
    const prefs = stationPrefs();
    const { calls, box } = await open('입고', { prefs });
    const toggle = within(box).getByLabelText('바코드 인쇄대기 추가');

    expect(toggle).toBeChecked();
    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 입고수량'), {
      target: { value: '0' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByText('화이트 2개 → D-04-12');

    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')).toHaveLength(1)
    );
    expect(posts(calls, '/inventory/label-queue')[0].body).toEqual({
      items: [{ skuId: 'sku-1', copies: 2, received: true }],
    });
    const order = calls.map((c) => c.path);
    expect(order.indexOf('/inbound/simple')).toBeLessThan(
      order.indexOf('/inventory/label-queue')
    );

    fireEvent.click(
      within(box).getByRole('button', { name: '바코드 인쇄대기 목록' })
    );
    expect(
      await screen.findByRole('dialog', { name: /^인쇄대기 목록/ })
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: /^인쇄대기 목록/ })
      ).toBeNull()
    );
    expect(
      screen.getByRole('dialog', { name: '상품 입고' })
    ).toBeInTheDocument();
  });

  it('바코드번호 칸은 상품코드가 아니라 등록된 바코드를 보여 준다', async () => {
    const { box } = await open('입고');

    expect(within(box).getByText('10440720001')).toBeInTheDocument();
    expect(within(box).queryByText('C-1')).toBeNull();
  });

  it('인쇄대기 목록을 열었다 닫아도 넣던 수량이 남는다', async () => {
    const { box } = await open('입고');
    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(
      within(box).getByRole('button', { name: '바코드 인쇄대기 목록' })
    );
    await screen.findByRole('dialog', { name: /^인쇄대기 목록/ });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: /^인쇄대기 목록/ })
      ).toBeNull()
    );

    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('2');
  });

  it('인쇄대기 목록이 떠 있는 동안 뒤 창은 못 만지고, 닫으면 누른 단추로 돌아온다', async () => {
    const { box } = await open('입고');
    const button = within(box).getByRole('button', {
      name: '바코드 인쇄대기 목록',
    });
    act(() => button.focus());
    fireEvent.click(button);
    const list = await screen.findByRole('dialog', { name: /^인쇄대기 목록/ });

    expect(box.closest('[inert]')).not.toBeNull();
    expect(list.closest('[inert]')).toBeNull();

    const close = within(list).getByRole('button', { name: '닫기' });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(button).toHaveFocus());
    expect(box.closest('[inert]')).toBeNull();
  });

  it('바코드입고와 출고는 인쇄대기 추가를 저절로 켜지 않는다', async () => {
    const { box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    expect(
      within(box).getByLabelText('바코드 인쇄대기 추가')
    ).not.toBeChecked();
    expect(within(box).getByText(/없으면 개별입고로/)).toBeInTheDocument();

    fireEvent.click(within(box).getByRole('button', { name: /닫기/ }));
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '출고' }
      )
    );
    const out = await screen.findByRole('dialog', { name: '상품 출고' });

    expect(
      within(out).getByLabelText('바코드 인쇄대기 추가')
    ).not.toBeChecked();
  });

  it('인쇄대기 추가를 켜고 출고하면 출고 수량만큼 입고됨으로 쌓는다', async () => {
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');
    const { calls, box } = await open('출고', { prefs });

    expect(within(box).getByLabelText('바코드 인쇄대기 추가')).toBeChecked();
    fireEvent.change(within(box).getByLabelText('화이트 출고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await within(box).findByText('화이트 2개');

    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')[0]?.body).toEqual({
        items: [{ skuId: 'sku-1', copies: 2, received: true }],
      })
    );
  });

  it('인쇄대기 추가를 끄면 쌓지 않는다', async () => {
    const prefs = stationPrefs();
    const { calls, box } = await open('입고', { prefs });

    fireEvent.click(within(box).getByLabelText('바코드 인쇄대기 추가'));
    expect(prefs.get(IO_LABEL_QUEUE_KEY)).toBe('0');
    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByText('화이트 2개 → D-04-12');

    expect(posts(calls, '/inventory/label-queue')).toEqual([]);
  });

  it('입고가 실패하면 인쇄대기에 쌓지 않는다', async () => {
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');
    const { calls, box } = await open('입고', {
      prefs,
      reply: (call) => {
        if (call.path === '/inbound/simple') throw new Error('down');

        return reply(call);
      },
    });

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByRole('alert');

    expect(posts(calls, '/inventory/label-queue')).toEqual([]);
  });

  it('쌓기가 실패해도 입고 결과는 두고 인쇄대기에 못 넣었다고 알린다', async () => {
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');
    const { box } = await open('입고', {
      prefs,
      reply: (call) => {
        if (call.path === '/inventory/label-queue') throw new Error('down');

        return reply(call);
      },
    });

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '입고는 됐는데 인쇄대기에 못 넣었어요'
    );
    expect(within(box).getByRole('status')).toHaveTextContent(
      '화이트 2개 → D-04-12'
    );
  });

  const queueOn = () => {
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');

    return prefs;
  };

  const queued = (calls: Call[]) =>
    posts(calls, '/inventory/label-queue').flatMap(
      (c) => (c.body as { items: { skuId: string; copies: number }[] }).items
    );

  it('200장이 넘는 인쇄대기 매수는 자르지 않고 나눠 쌓는다', async () => {
    const { calls, box } = await open('입고', { prefs: queueOn() });

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '201' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 입고수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')[0]?.body).toEqual({
        items: [
          { skuId: 'sku-1', copies: 200, received: true },
          { skuId: 'sku-1', copies: 1, received: true },
          { skuId: 'sku-2', copies: 2, received: true },
        ],
      })
    );
  });

  it('나눈 것이 500개를 넘으면 요청을 나눠 모두 쌓는다', async () => {
    const { calls, box } = await open('입고', { prefs: queueOn() });

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '100100' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')).toHaveLength(2)
    );
    expect(queued(calls)).toHaveLength(501);
    expect(queued(calls).reduce((t, i) => t + i.copies, 0)).toBe(100_100);
  });

  it('출고는 줄마다 성공하는 대로 쌓아, 뒤 줄이 끝나지 않아도 앞 줄은 쌓인다', async () => {
    const { calls, box } = await open('출고', {
      prefs: queueOn(),
      reply: (call) => {
        if (
          call.path === '/inventory/stocks/adjust' &&
          (call.body as { skuId: string }).skuId === 'sku-2'
        )
          return new Promise(() => {});

        return reply(call);
      },
    });

    fireEvent.change(within(box).getByLabelText('화이트 출고수량'), {
      target: { value: '2' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 출고수량'), {
      target: { value: '1' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));

    await waitFor(() =>
      expect(queued(calls)).toEqual([
        { skuId: 'sku-1', copies: 2, received: true },
      ])
    );
  });

  it('인쇄대기 쌓기를 기다리지 않고 다음 바코드를 받고, 늦은 실패가 앞 경고를 지우지 않는다', async () => {
    let refuse: (e: Error) => void = () => {};
    const { calls, box } = await open('입고', {
      prefs: queueOn(),
      reply: (call) => {
        if (call.path === '/inventory/label-queue')
          return new Promise((_, no) => {
            refuse = no;
          });

        return reply(call);
      },
    });
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));
    const bar = within(box).getByLabelText('바코드 번호');

    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });
    await within(box).findByText('화이트 1개 → D-04-12');
    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')).toHaveLength(1)
    );

    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(2)
    );
    await waitFor(() =>
      expect(posts(calls, '/inventory/label-queue')).toHaveLength(2)
    );

    fireEvent.change(bar, { target: { value: '999' } });
    fireEvent.keyDown(bar, { key: 'Enter' });
    await within(box).findByText('등록되지 않은 바코드예요 999');

    refuse(new Error('down'));

    expect(
      await within(box).findByText('입고는 됐는데 인쇄대기에 못 넣었어요')
    ).toBeInTheDocument();
    expect(
      within(box).getByText('등록되지 않은 바코드예요 999')
    ).toBeInTheDocument();
    expect(within(box).queryByText(/앞 바코드를 처리하는 중이에요/)).toBeNull();
  });

  it('출고가 일부만 되고 다시 출고해도 된 옵션은 인쇄대기에 한 번만 쌓인다', async () => {
    let refuse = true;
    const { calls, box } = await open('출고', {
      prefs: queueOn(),
      reply: (call) => {
        if (
          call.path === '/inventory/stocks/adjust' &&
          (call.body as { skuId: string }).skuId === 'sku-2' &&
          refuse
        )
          throw new Error('down');

        return reply(call);
      },
    });

    fireEvent.change(within(box).getByLabelText('화이트 출고수량'), {
      target: { value: '2' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 출고수량'), {
      target: { value: '1' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await within(box).findByRole('alert');

    refuse = false;
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await within(box).findByText('블랙 1개');

    await waitFor(() =>
      expect(queued(calls)).toEqual([
        { skuId: 'sku-1', copies: 2, received: true },
        { skuId: 'sku-2', copies: 1, received: true },
      ])
    );
  });

  it('켠 인쇄대기 추가는 다음 창에서도 켜져 있다', async () => {
    const prefs = stationPrefs();
    const { box } = await open('입고', { prefs });

    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    fireEvent.click(within(box).getByLabelText('바코드 인쇄대기 추가'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull()
    );
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '출고' }
      )
    );
    const next = await screen.findByRole('dialog', { name: '상품 출고' });

    expect(within(next).getByLabelText('바코드 인쇄대기 추가')).toBeChecked();
  });

  it('한글 조합 중 Esc 는 창을 닫지 않는다', async () => {
    const { box } = await open('입고');

    fireEvent.keyDown(within(box).getByLabelText('작업메모'), {
      key: 'Escape',
      isComposing: true,
    });

    expect(
      screen.getByRole('dialog', { name: '상품 입고' })
    ).toBeInTheDocument();
  });

  it('응답이 끊겨 다시 입고해도 같은 키로 보내 두 번 들어가지 않는다', async () => {
    let drop = true;
    const view = renderStock((call) => {
      if (call.path === '/inbound/simple' && drop) {
        drop = false;
        throw new Error('timeout');
      }

      return reply(call);
    });
    await screen.findByText('화이트');
    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '입고' }
      )
    );
    const box = await screen.findByRole('dialog', { name: '상품 입고' });

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '30' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByRole('alert');
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));
    await within(box).findByText('화이트 30개 → D-04-12');

    const keys = posts(view.calls, '/inbound/simple').map(
      (c) => c.idempotencyKey
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it.each([
    ['입고', '/inbound/simple'],
    ['출고', '/inventory/stocks/adjust'],
  ] as const)(
    '%s가 거절된 뒤 같은 내용으로 다시 누르면 새 키로 보낸다',
    async (io, path) => {
      let reject = true;
      const { calls, box } = await open(io, {
        reply: (call) => {
          if (call.path === path && reject) {
            reject = false;
            throw new ApiError('거절', 400, 'BAD_REQUEST');
          }

          return reply(call);
        },
      });

      fireEvent.change(within(box).getByLabelText(`화이트 ${io}수량`), {
        target: { value: '2' },
      });
      fireEvent.click(within(box).getByRole('button', { name: `${io}하기` }));
      await within(box).findByRole('alert');
      fireEvent.click(within(box).getByRole('button', { name: `${io}하기` }));
      await within(box).findByText(
        io === '입고' ? '화이트 2개 → D-04-12' : '화이트 2개'
      );

      const [first, second] = posts(calls, path);
      expect(second.idempotencyKey).toEqual(expect.any(String));
      expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    }
  );

  it('바코드입고: 수량칸에 바코드가 찍히면 입고하지 않는다', async () => {
    const { calls, box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

    fireEvent.change(within(box).getByLabelText('수량'), {
      target: { value: '8801234567890' },
    });
    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '수량칸에 바코드가 찍혔어요'
    );
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('바코드출고: 앞 바코드를 처리하는 중에 찍은 바코드는 칸을 비우고 다시 찍어 달라고 한다', async () => {
    const { box } = await open('출고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드출고' }));

    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });
    fireEvent.change(bar, { target: { value: '999' } });
    fireEvent.keyDown(bar, { key: 'Enter' });

    expect(bar).toHaveValue('');
    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '앞 바코드를 처리하는 중이에요. 999 를 다시 찍어 주세요'
    );
  });
});

const FRESH = {
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
};
const SHELVES = [
  { id: 'loc-d', code: 'D-04-12' },
  { id: 'loc-z', code: 'Z-02-09' },
];

function shelfReply(
  skus: StockSku[],
  over: (call: Call) => unknown = () => undefined
): Reply {
  return (call) => {
    const answer = over(call);

    if (answer !== undefined) return answer;
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group({ skus })]);
    if (call.path === '/inventory/work-context')
      return { permissions: { createShelf: true } };
    if (call.path.startsWith('/locations/warehouses/w-1?')) {
      const term = new URLSearchParams(call.path.split('?')[1]).get('search');
      const items = SHELVES.filter((l) => term && l.code.includes(term));

      return { items, total: items.length };
    }
    if (call.path === '/inbound/simple')
      return { id: 'r-1', lines: [{ id: 'l-1', skuId: 'sku-1', quantity: 1 }] };

    return reply(call);
  };
}

const STOCK = '/inventory/stocks/sku/sku-1/warehouse/w-1';
const stock = (usual: Partial<StockSku>) => ({
  summary: null,
  details: [],
  ...usual,
});

function gate() {
  let open = () => {};
  const wait = new Promise<void>((done) => {
    open = done;
  });

  return { wait, open: () => open() };
}

const bodies = (calls: Call[]) =>
  posts(calls, '/inbound/simple').map((c) => {
    const { idempotencyKey: _, ...body } = c.body as Record<string, unknown>;

    return body;
  });

const fill = (box: HTMLElement, label: string, value: string) => {
  const input = within(box).getByLabelText(label);
  act(() => input.focus());
  fireEvent.change(input, { target: { value } });

  return input;
};
const submit = (box: HTMLElement) =>
  fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

describe('입고하면서 선반까지 넣기', () => {
  it('정해진 선반이 미리 채워지고 그 선반으로 보낸다', async () => {
    const { calls, box } = await open('입고', { reply: shelfReply([sku()]) });

    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('D-04-12');
    fill(box, '화이트 입고수량', '2');
    submit(box);

    expect(
      await within(box).findByText('화이트 2개 → D-04-12')
    ).toBeInTheDocument();
    expect(bodies(calls)).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 2, locationId: 'loc-d' }],
      },
    ]);
  });

  it('정해진 선반이 없는 상품은 고른 선반을 기억하게 보내고, 다음부터 서버가 알려 준 정해진 선반으로 보인다', async () => {
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(FRESH)], (call) =>
        call.path === STOCK
          ? stock({
              usualShelfId: 'loc-d',
              usualShelfCode: 'D-04-12',
              canRememberUsual: false,
            })
          : undefined
      ),
    });

    const shelf = fill(box, '화이트 위치', 'z0209');
    fireEvent.keyDown(shelf, { key: 'Enter' });
    await waitFor(() =>
      expect(within(box).getByLabelText('화이트 입고수량')).toHaveFocus()
    );
    expect(shelf).toHaveValue('Z-02-09');
    fill(box, '화이트 입고수량', '10');
    submit(box);

    await within(box).findByText('화이트 10개 → Z-02-09');
    expect(bodies(calls)[0].items).toEqual([
      {
        skuId: 'sku-1',
        quantity: 10,
        locationId: 'loc-z',
        rememberAsUsual: true,
      },
    ]);
    await waitFor(() => expect(shelf).toHaveValue('D-04-12'));
    expect(within(box).getByText('정해진 선반')).toBeInTheDocument();
  });

  it('서버가 기억하지 못하는 상품이면 기억하라고 보내지 않는다', async () => {
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku({ ...FRESH, canRememberUsual: false })]),
    });

    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '1');
    submit(box);

    await within(box).findByText('화이트 1개 → Z-02-09');
    expect(bodies(calls)[0].items).toEqual([
      { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
    ]);
  });

  it('정해진 선반이 없는 상품을 비워 두면 선반 없이 보내고 안 넣었다고 알린다', async () => {
    const { calls, box } = await open('입고', {
      reply: shelfReply([
        sku({ ...FRESH, usualShelfCode: '창고 앞', shelfPosition: '창고 앞' }),
      ]),
    });

    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('');
    fill(box, '화이트 입고수량', '5');
    submit(box);

    await within(box).findByText('화이트 5개 입고 · 아직 선반에 안 넣었어요');
    expect(bodies(calls)[0].items).toEqual([{ skuId: 'sku-1', quantity: 5 }]);
  });

  it.each([
    ['모두 선반에 넣으면', {}, '화이트 외 1건 입고'],
    [
      '남은 것이 있으면',
      FRESH,
      '화이트 외 1건 입고 · 1건은 아직 선반에 안 넣었어요',
    ],
  ])('여러 옵션: %s 건수로 알린다', async (_, second, text) => {
    const { box } = await open('입고', {
      reply: shelfReply([
        sku(),
        sku({ skuId: 'sku-2', skuName: '블랙', ...second }),
      ]),
    });

    fill(box, '화이트 입고수량', '1');
    fill(box, '블랙 입고수량', '1');
    submit(box);

    expect(await within(box).findByText(text)).toBeInTheDocument();
  });

  it('수량이 없으면 모든 수량 칸이 빨갛고 첫 칸으로 가며, 수량을 넣을 때까지 남는다', async () => {
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(), sku({ skuId: 'sku-2', skuName: '블랙' })]),
    });
    const white = within(box).getByLabelText('화이트 입고수량');
    const black = within(box).getByLabelText('블랙 입고수량');

    submit(box);

    await waitFor(() =>
      expect(within(box).getByRole('status')).toHaveTextContent(
        '입고수량을 넣어 주세요'
      )
    );
    expect(within(box).queryByRole('alert')).toBeNull();
    expect(white).toBeInvalid();
    expect(black).toBeInvalid();
    await waitFor(() => expect(white).toHaveFocus());

    fireEvent.change(white, { target: { value: '0' } });
    expect(white).toBeInvalid();
    fireEvent.change(black, { target: { value: '1' } });
    expect(white).not.toBeInvalid();
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('정해진 선반이 있는 상품의 선반을 비우면 막고 그 칸으로 간다', async () => {
    const { calls, box } = await open('입고', { reply: shelfReply([sku()]) });

    fill(box, '화이트 입고수량', '1');
    const shelf = fill(box, '화이트 위치', '');
    submit(box);

    expect(await within(box).findByText(/넣을 선반을/)).toHaveTextContent(
      '화이트를 넣을 선반을 골라 주세요'
    );
    expect(shelf).toBeInvalid();
    expect(shelf).toHaveFocus();
    expect(posts(calls, '/inbound/simple')).toEqual([]);

    fireEvent.change(shelf, { target: { value: 'z' } });
    expect(shelf).toBeInvalid();
    fireEvent.change(shelf, { target: { value: 'z0209' } });
    fireEvent.keyDown(shelf, { key: 'Enter' });
    await waitFor(() => expect(shelf).not.toBeInvalid());
  });

  it('틀린 선반 칸의 표시는 다른 칸이 틀려도 그 칸을 고칠 때까지 남는다', async () => {
    const { box } = await open('입고', {
      reply: shelfReply(
        [sku(FRESH), sku({ skuId: 'sku-2', skuName: '블랙' })],
        (call) => (call.path.endsWith('/columns') ? [] : undefined)
      ),
    });
    fill(box, '화이트 입고수량', '1');
    fill(box, '블랙 입고수량', '1');
    const white = fill(box, '화이트 위치', 'z0210');
    submit(box);
    await waitFor(() => expect(white).toBeInvalid());

    fill(box, '화이트 입고수량', '');
    const black = fill(box, '블랙 위치', '');
    submit(box);
    await waitFor(() => expect(black).toHaveFocus());
    expect(black).toBeInvalid();
    expect(white).toBeInvalid();

    fireEvent.change(white, { target: { value: '' } });
    expect(white).not.toBeInvalid();
    expect(black).toBeInvalid();
  });

  it('선반을 새로 만들면 다른 옵션의 정해진 선반을 다시 읽고, 넣던 것은 남긴 채 새 선반으로 입고한다', async () => {
    let isMade = false;
    const made = {
      usualShelfId: 'loc-q',
      usualShelfCode: 'Q-01-01',
      canRememberUsual: false,
    };
    const { calls, box } = await open('입고', {
      reply: shelfReply(
        [sku(FRESH), sku({ ...FRESH, skuId: 'sku-2', skuName: '블랙' })],
        (call) => {
          if (call.path.endsWith('/columns')) return [{ columnName: 'Q' }];
          if (call.path.includes('/racks?')) return [];
          if (call.path.endsWith('/shelves')) {
            isMade = true;

            return { id: 'loc-q', code: 'Q-01-01' };
          }
          if (call.path === STOCK) return stock(FRESH);
          if (call.path === '/inventory/stocks/sku/sku-2/warehouse/w-1')
            return stock(isMade ? made : FRESH);

          return undefined;
        }
      ),
    });
    fill(box, '블랙 입고수량', '2');
    fill(box, '화이트 입고수량', '1');
    fill(box, '화이트 위치', 'q0101');
    fireEvent.click(
      await within(box).findByRole('option', { name: 'Q-01-01 새로 만들기' })
    );

    await waitFor(() =>
      expect(within(box).getByLabelText('블랙 위치')).toHaveValue('Q-01-01')
    );
    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Q-01-01');
    expect(within(box).getByLabelText('블랙 입고수량')).toHaveValue('2');
    submit(box);

    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    expect(bodies(calls)[0].items).toEqual([
      {
        skuId: 'sku-1',
        quantity: 1,
        locationId: 'loc-q',
        rememberAsUsual: true,
      },
      { skuId: 'sku-2', quantity: 2, locationId: 'loc-q' },
    ]);
  });

  it.each([
    [true, '없는 위치예요 Z-02-10 · 위치 칸에서 고르거나 새로 만들어 주세요'],
    [false, '없는 위치예요 Z-02-10 · 관리자에게 요청해 주세요'],
  ])(
    '없는 번호로 입고하면 막는다 (만들 권한 %s)',
    async (createShelf, text) => {
      const { calls, box } = await open('입고', {
        reply: shelfReply(
          [sku(), sku({ skuId: 'sku-2', skuName: '블랙' })],
          (call) =>
            call.path === '/inventory/work-context'
              ? { permissions: { createShelf } }
              : undefined
        ),
      });

      fill(box, '화이트 입고수량', '1');
      fill(box, '블랙 입고수량', '3');
      const shelf = fill(box, '블랙 위치', 'z0210');
      submit(box);

      expect(await within(box).findByText(text)).toBeInTheDocument();
      expect(shelf).toBeInvalid();
      expect(shelf).toHaveFocus();
      expect(within(box).getByLabelText('화이트 위치')).not.toBeInvalid();
      expect(posts(calls, '/inbound/simple')).toEqual([]);
    }
  );

  it('서버가 선반을 거절하면 이유를 남기고 적은 선반과 수량을 둔다', async () => {
    const { box } = await open('입고', {
      reply: shelfReply([sku()], (call) => {
        if (call.path === '/inbound/simple')
          throw new ApiError(
            'POST /inbound/simple → 400',
            400,
            'BAD_REQUEST',
            undefined,
            undefined,
            undefined,
            '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요'
          );

        return undefined;
      }),
    });

    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '4');
    submit(box);

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요'
    );
    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09');
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('4');
  });

  it('응답이 끊긴 뒤 다시 누르면 고른 선반까지 같은 본문을 같은 키로 보낸다', async () => {
    let drop = true;
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(FRESH)], (call) => {
        if (call.path === '/inbound/simple' && drop) {
          drop = false;
          throw new Error('timeout');
        }

        return undefined;
      }),
    });

    fill(box, '화이트 위치', 'z0209');
    fill(box, '화이트 입고수량', '3');
    submit(box);
    await within(box).findByRole('alert');
    submit(box);
    await within(box).findByText('화이트 3개 → Z-02-09');

    const [first, second] = posts(calls, '/inbound/simple');
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
  });

  it('위치 목록의 Esc 는 창을 닫지 않고, 위치 칸의 Enter 는 입고하지 않는다', async () => {
    const { calls, box } = await open('입고', { reply: shelfReply([sku()]) });
    fill(box, '화이트 입고수량', '1');
    const shelf = within(box).getByLabelText('화이트 위치');
    act(() => shelf.focus());

    fireEvent.keyDown(shelf, { key: 'Escape' });
    expect(box).toBeInTheDocument();
    fireEvent.keyDown(shelf, { key: 'Enter' });

    expect(within(box).getByLabelText('화이트 입고수량')).toHaveFocus();
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('위치 도움말은 물음표로 열고, 다시 누르거나 바깥을 누르거나 Esc 로 닫는다', async () => {
    const { box } = await open('입고', { reply: shelfReply([sku()]) });
    const help = within(box).getByRole('button', { name: '위치 도움말' });
    const note = () => within(box).queryByRole('note');

    expect(note()).toBeNull();
    fireEvent.click(help);
    expect(help).toHaveAttribute('aria-expanded', 'true');
    for (const line of [
      '선반까지 한 번에 넣을 수 있어요',
      '정해진 선반이 있으면 미리 채워져요.',
      '다른 선반에 넣으려면 번호를 적거나 찍어 주세요.',
      '정해진 선반이 없는 상품은 비워 둬도 돼요. 적치에서 나중에 넣을 수 있어요.',
    ])
      expect(within(box).getByText(line)).toBeInTheDocument();
    fireEvent.click(help);
    expect(note()).toBeNull();

    fireEvent.click(help);
    fireEvent.mouseDown(within(box).getByLabelText('작업메모'));
    expect(note()).toBeNull();

    fireEvent.click(help);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(note()).toBeNull();
    expect(box).toBeInTheDocument();
  });

  it('입고하기는 스크롤되는 옵션 목록 밖에 있고 설명 글이 없다', async () => {
    const { box } = await open('입고', { reply: shelfReply([sku()]) });
    const button = within(box).getByRole('button', { name: '입고하기' });
    const scroller = within(box).getByRole('table').parentElement;

    expect(scroller).toHaveClass('scroll');
    expect(scroller).not.toContainElement(button);
    expect(within(box).queryByText(/옵션 이동/)).toBeNull();
  });

  it('출고 창은 위치 글자·안내·단추 자리와 요청 본문이 그대로다', async () => {
    const { calls, box } = await open('출고', { reply: shelfReply([sku()]) });

    expect(within(box).queryByRole('combobox')).toBeNull();
    expect(
      within(box).queryByRole('button', { name: '위치 도움말' })
    ).toBeNull();
    expect(within(box).getByText('C-03-11')).toHaveClass('loc');
    expect(
      within(box).getByText('↑↓ 옵션 이동 · Enter 출고')
    ).toBeInTheDocument();
    expect(within(box).getByRole('table').nextElementSibling).toContainElement(
      within(box).getByRole('button', { name: '출고하기' })
    );

    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '출고수량을 넣어 주세요'
    );
    expect(within(box).getByLabelText('화이트 출고수량')).not.toBeInvalid();

    fireEvent.change(within(box).getByLabelText('화이트 출고수량'), {
      target: { value: '1' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '출고하기' }));
    await waitFor(() =>
      expect(within(box).getByRole('status')).toHaveTextContent(
        '출고 완료화이트 1개'
      )
    );
    const [{ body }] = posts(calls, '/inventory/stocks/adjust');
    expect(body).toEqual({
      skuId: 'sku-1',
      warehouseId: 'w-1',
      locationId: 'loc-a',
      delta: -1,
      reason: '출고',
      idempotencyKey: expect.any(String),
    });
  });
});

describe('바코드입고의 선반', () => {
  const withUsual = (answer: () => unknown) =>
    shelfReply([sku()], (call) => (call.path === STOCK ? answer() : undefined));

  async function openBarcode(
    barReply: Reply,
    opts: Parameters<typeof renderStock>[1] = {}
  ) {
    const view = await open('입고', { reply: barReply, ...opts });
    fireEvent.click(within(view.box).getByRole('tab', { name: '바코드입고' }));
    const bar = within(view.box).getByLabelText('바코드 번호');
    const scan = (code: string) => {
      fireEvent.change(bar, { target: { value: code } });
      fireEvent.keyDown(bar, { key: 'Enter' });
    };

    return { ...view, bar, scan };
  }

  it('탭을 바꾸면 바로 바코드 칸에 있어 이어서 찍을 수 있다', async () => {
    const { bar } = await openBarcode(shelfReply([sku()]));

    expect(bar).toHaveFocus();
  });

  it('인쇄대기 추가를 켜고 꺼도 바코드 칸으로 돌아온다', async () => {
    const { box, bar } = await openBarcode(shelfReply([sku()]));
    const check = within(box).getByLabelText('바코드 인쇄대기 추가');
    act(() => check.focus());

    fireEvent.click(check);

    expect(check).toBeChecked();
    expect(bar).toHaveFocus();
  });

  it('정해진 선반이 있으면 그 선반에 넣고 바코드 칸에 머문다', async () => {
    const { calls, box, bar, scan } = await openBarcode(
      withUsual(() => ({
        summary: null,
        details: [],
        usualShelfId: 'loc-z',
        usualShelfCode: 'Z-02-09',
      }))
    );

    scan('8801');

    await within(box).findByText('화이트 1개 → Z-02-09');
    expect(bodies(calls)[0].items).toEqual([
      { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
    ]);
    expect(bar).toHaveValue('');
    expect(bar).toHaveFocus();
  });

  it('정해진 선반이 없으면 묻지 않고 입고존에 넣었다고 알린다', async () => {
    const { calls, box, bar, scan } = await openBarcode(
      withUsual(() => ({
        summary: null,
        details: [],
        usualShelfId: null,
        usualShelfCode: '창고 앞',
      }))
    );

    scan('8801');

    await within(box).findByText(
      '화이트 1개 입고 · 정해진 선반이 없어 적치에 남겼어요'
    );
    expect(bodies(calls)[0].items).toEqual([{ skuId: 'sku-1', quantity: 1 }]);
    expect(bar).toHaveFocus();
  });

  it.each([
    [
      '조회가 실패하면',
      () => {
        throw new Error('GET → 500');
      },
    ],
    ['응답에 정해진 선반이 없으면', () => ({ summary: null, details: [] })],
  ])('%s 입고하지 않고 오류를 보인다', async (_, answer) => {
    const { calls, box, bar, scan } = await openBarcode(withUsual(answer));

    scan('8801');

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '정해진 선반을 읽지 못해 입고하지 않았어요'
    );
    expect(posts(calls, '/inbound/simple')).toEqual([]);
    expect(bar).toHaveFocus();
  });

  const BLACK = {
    id: 'sku-2',
    code: 'C-2',
    name: '블랙',
    currentStock: 4,
    safetyStock: 0,
  };
  const twoSkus = (over: (call: Call) => unknown = () => undefined) =>
    shelfReply([sku(), sku({ skuId: 'sku-2', skuName: '블랙' })], (call) => {
      const answer = over(call);

      if (answer !== undefined) return answer;
      if (call.path.startsWith('/inventory/skus?barcode=8802')) return [BLACK];
      if (call.path === '/inventory/stocks/sku/sku-2/warehouse/w-1')
        return stock({ usualShelfId: null });

      return undefined;
    });
  const WHITE_BODY = {
    warehouseId: 'w-1',
    items: [{ skuId: 'sku-1', quantity: 1, locationId: 'loc-d' }],
  };
  const BLACK_BODY = {
    warehouseId: 'w-1',
    items: [{ skuId: 'sku-2', quantity: 1 }],
  };
  const keys = (calls: Call[]) =>
    posts(calls, '/inbound/simple').map((c) => c.idempotencyKey);

  it('앞 바코드를 처리하는 중에 찍은 바코드도 찍은 차례로 모두 입고하고, 앞 실패를 지우지 않는다', async () => {
    const lookup = gate();
    const { calls, box, bar, scan } = await openBarcode(
      twoSkus((call) =>
        call.path.startsWith('/inventory/skus?barcode=8802')
          ? lookup.wait.then(() => [BLACK])
          : undefined
      )
    );

    scan('8802');
    scan('999');
    scan('8801');
    scan('8801');
    expect(bar).toHaveValue('');
    expect(bar).toHaveFocus();
    expect(bodies(calls)).toEqual([]);

    lookup.open();
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(3)
    );
    expect(bodies(calls)).toEqual([BLACK_BODY, WHITE_BODY, WHITE_BODY]);
    expect(new Set(keys(calls)).size).toBe(3);
    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        '등록되지 않은 바코드예요 999'
      )
    );
    expect(bar).toHaveFocus();
  });

  it('바코드입고는 개별입고에 넣던 수량과 선반과 틀린 칸 표시를 건드리지 않는다', async () => {
    const { box } = await open('입고', { reply: shelfReply([sku()]) });
    fill(box, '화이트 입고수량', '7');
    fill(box, '화이트 위치', '');
    submit(box);
    await within(box).findByText(/넣을 선반을/);

    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));
    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: '8801' } });
    fireEvent.keyDown(bar, { key: 'Enter' });
    await within(box).findByText('화이트 1개 → D-04-12');
    fireEvent.click(within(box).getByRole('tab', { name: '개별입고' }));

    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('7');
    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('');
    expect(within(box).getByLabelText('화이트 위치')).toBeInvalid();
    expect(within(box).getAllByText('4 개').length).toBeGreaterThan(0);
  });

  it('선반 id 는 있는데 번호가 비어 오면 입고하지 않는다', async () => {
    const { calls, box, scan } = await openBarcode(
      withUsual(() => stock({ usualShelfId: 'loc-z', usualShelfCode: '' }))
    );

    scan('8801');

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '정해진 선반을 읽지 못해 입고하지 않았어요'
    );
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('결과를 모르면 뒤에 찍은 것을 두고 기다리고, 다시 확인하면 처음 본문과 키로 보낸 뒤 이어 간다', async () => {
    let drop = true;
    let reads = 0;
    const { calls, box, bar, scan } = await openBarcode(
      shelfReply([sku()], (call) => {
        if (call.path === '/inbound/simple' && drop) {
          drop = false;
          throw new Error('timeout');
        }
        if (call.path === STOCK) {
          reads += 1;

          return reads === 1
            ? stock({ usualShelfId: 'loc-d', usualShelfCode: 'D-04-12' })
            : stock({ usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' });
        }

        return undefined;
      })
    );

    scan('8801');
    scan('8801');
    const retry = await within(box).findByRole('button', { name: '다시 확인' });
    expect(
      within(box).queryByRole('button', { name: '이 스캔 제외' })
    ).toBeNull();
    expect(posts(calls, '/inbound/simple')).toHaveLength(1);

    fireEvent.click(retry);
    expect(bar).toHaveFocus();
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(3)
    );
    const [first, second, third] = posts(calls, '/inbound/simple');
    expect(second.body).toEqual(first.body);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(bodies(calls)[2].items).toEqual([
      { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
    ]);
  });

  it('찍은 바코드를 입고하는 동안에는 창이 닫히지 않고, 끝나면 닫힌다', async () => {
    const sending = gate();
    const { box, scan } = await openBarcode(
      twoSkus((call) =>
        call.path === '/inbound/simple'
          ? sending.wait.then(() => ({
              id: 'r-1',
              lines: [{ id: 'l-1', skuId: 'sku-1', quantity: 1 }],
            }))
          : undefined
      ),
      { store: createOperationStore(crypto.randomUUID()) }
    );

    scan('8801');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(box).toBeInTheDocument();
    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '찍은 바코드를 입고하는 중이에요. 끝나면 닫아 주세요'
    );

    sending.open();
    await within(box).findByText('화이트 1개 → D-04-12');
    await waitFor(() => {
      fireEvent.click(within(box).getByRole('button', { name: /닫기/ }));
      expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull();
    });
  });

  it('결과를 모르는 채 창을 닫으면 뒤에 찍은 것은 보내지 않고, 다시 열면 처음 본문과 키로 이어 보낸다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');
    let lost = true;
    let usual = { usualShelfId: 'loc-d', usualShelfCode: 'D-04-12' };
    const barReply = twoSkus((call) => {
      if (call.path === STOCK) return stock(usual);
      if (call.path !== '/inbound/simple') return undefined;
      if (lost) throw new NetworkError(new Error('timeout'));

      return { id: 'r-1', lines: [{ id: 'l-1', skuId: 'x', quantity: 1 }] };
    });
    const first = await openBarcode(barReply, { store, prefs });

    first.scan('8801');
    first.scan('8802');
    await waitFor(() =>
      expect(posts(first.calls, '/inbound/simple')).toHaveLength(4)
    );
    await waitFor(async () =>
      expect((await store.pending('worker'))[0].status).toBe('uncertain')
    );
    await waitFor(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull();
    });
    const [key] = keys(first.calls);
    expect(new Set(keys(first.calls)).size).toBe(1);
    expect(posts(first.calls, '/inventory/label-queue')).toEqual([]);
    first.unmount();

    lost = false;
    usual = { usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' };
    const again = await open('입고', { reply: barReply, store, prefs });

    await waitFor(() =>
      expect(posts(again.calls, '/inbound/simple')).toHaveLength(2)
    );
    expect(keys(again.calls)[0]).toBe(key);
    expect(keys(again.calls)[1]).not.toBe(key);
    expect(posts(again.calls, '/inbound/simple').map((c) => c.body)).toEqual([
      { ...WHITE_BODY, contractVersion: 2, idempotencyKey: key },
      {
        ...BLACK_BODY,
        contractVersion: 2,
        idempotencyKey: keys(again.calls)[1],
      },
    ]);
    await waitFor(() =>
      expect(posts(again.calls, '/inventory/label-queue')).toHaveLength(2)
    );
    await waitFor(async () =>
      expect(await store.draft('worker:scan:stock-inbound:w-1')).toEqual([])
    );
  });
});

describe('다시 재생되는 스캔', () => {
  const SCANS = 'worker:scan:stock-inbound:w-1';
  const OK = { id: 'r-1', lines: [{ id: 'l-1', skuId: 'sku-1', quantity: 1 }] };
  const LINE = {
    skuId: 'sku-1',
    name: '화이트',
    quantity: 1,
    memo: '',
    shelf: { id: 'loc-d', code: 'D-04-12' },
  };
  const EVENT = {
    warehouseId: 'w-1',
    code: '8801',
    quantity: '1',
    memo: '',
    toQueue: true,
  };
  const usualD = (quantity = 3) => ({
    summary: null,
    details: [
      {
        locationId: 'loc-d',
        locationCode: 'D',
        stockState: 'ON_HAND',
        quantity,
      },
    ],
    usualShelfId: 'loc-d',
    usualShelfCode: 'D-04-12',
  });
  const newStore = () => createOperationStore(crypto.randomUUID());
  type Store = ReturnType<typeof newStore>;
  const saved = (store: Store) =>
    store.draft<{ id: string; data: Record<string, unknown> }[]>(SCANS);
  const labels = (calls: Call[]) => posts(calls, '/inventory/label-queue');
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 30));
    });
  const scanIn = (box: HTMLElement, code: string) => {
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));
    const bar = within(box).getByLabelText('바코드 번호');
    fireEvent.change(bar, { target: { value: code } });
    fireEvent.keyDown(bar, { key: 'Enter' });
  };
  const beginOp = (store: Store, id: string, warehouseId: string) =>
    store.begin({
      id,
      scope: 'worker',
      resource: `/inbound/simple:${warehouseId}`,
      method: 'POST',
      path: '/inbound/simple',
      bodyJson: JSON.stringify({
        warehouseId,
        items: [{ skuId: 'sku-1', quantity: 1, locationId: 'loc-d' }],
        idempotencyKey: id,
        contractVersion: 2,
      }),
      createdAt: Date.now(),
    });

  it.each([
    ['넣기 전에 끊겼으면 한 번 넣고', {}, 1],
    ['넣기 시작한 뒤에 끊겼으면 또 넣지 않고', { labelled: true }, 0],
  ])(
    '입고가 끝난 스캔은 인쇄대기에 %s, 재고를 또 더하지 않는다',
    async (_, mark, times) => {
      const store = newStore();
      await beginOp(store, 'scan-1', 'w-1');
      await store.finish('scan-1', 'confirmed', OK);
      await store.draft(SCANS, () => [
        { id: 'scan-1', data: { ...EVENT, line: LINE, ...mark } },
      ]);
      const { calls, box } = await open('입고', {
        store,
        reply: shelfReply([sku({ onHandQuantity: 8 })], (call) =>
          call.path === STOCK ? usualD(9) : undefined
        ),
      });
      fill(box, '화이트 입고수량', '5');
      fill(box, '화이트 위치', 'z');

      await waitFor(async () => expect(await saved(store)).toEqual([]));
      await waitFor(() =>
        expect(within(box).getAllByText('9 개').length).toBeGreaterThan(0)
      );
      await settle();
      expect(posts(calls, '/inbound/simple')).toEqual([]);
      expect(labels(calls)).toHaveLength(times);
      expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('5');
      expect(within(box).getByLabelText('화이트 위치')).toHaveValue('z');
    }
  );

  it('인쇄대기에 넣기 시작했다고 저장한 뒤에 넣는다', async () => {
    const store = newStore();
    const prefs = stationPrefs();
    prefs.set(IO_LABEL_QUEUE_KEY, '1');
    const marks: unknown[] = [];
    const { calls, box } = await open('입고', {
      store,
      prefs,
      reply: shelfReply([sku()], (call) => {
        if (call.path === STOCK) return usualD();
        if (call.path === '/inventory/label-queue')
          return saved(store).then((events) => {
            marks.push(events?.length ? events[0].data.labelled : 'done');

            return { added: 1 };
          });

        return undefined;
      }),
    });

    scanIn(box, '8801');

    await waitFor(() => expect(marks).toHaveLength(1));
    expect([true, 'done']).toContain(marks[0]);
    expect(labels(calls)).toHaveLength(1);
  });

  it('끊긴 채 찍으면 알리고 닫을 수 있으며, 연결돼도 닫힌 창은 보내지 않고 다시 열면 보낸다', async () => {
    const store = newStore();
    const prefs = stationPrefs();
    const { calls, box } = await open('입고', {
      store,
      prefs,
      reply: shelfReply([sku()], (call) => {
        if (
          !onlineManager.isOnline() &&
          call.path.startsWith('/inventory/skus?barcode=')
        )
          throw new NetworkError(new Error('offline'));

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    try {
      act(() => onlineManager.setOnline(false));
      scanIn(box, '8801');

      expect(
        await within(box).findByRole('button', { name: '다시 확인' })
      ).toBeInTheDocument();
      expect(
        within(box).getByText(/상품을 찾지 못해 입고하지 않았어요 8801/)
      ).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull()
      );
      expect(await saved(store)).toHaveLength(1);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await settle();
    expect(posts(calls, '/inbound/simple')).toEqual([]);

    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '입고' }
      )
    );
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(1)
    );
    await waitFor(async () => expect(await saved(store)).toEqual([]));
  });

  it('상품을 찾은 뒤 입고를 보낼 때 끊겨도 닫을 수 있고 같은 키로 이어진다', async () => {
    const store = newStore();
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (call.path === '/inbound/simple' && !onlineManager.isOnline())
          throw new NetworkError(new Error('offline'));

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    try {
      act(() => onlineManager.setOnline(false));
      scanIn(box, '8801');
      await waitFor(async () => {
        expect(posts(calls, '/inbound/simple')).toHaveLength(4);
        expect((await store.pending('worker'))[0]?.status).toBe('uncertain');
      });
      await waitFor(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull();
      });
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await settle();
    const before = posts(calls, '/inbound/simple').length;

    fireEvent.click(
      within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
        'button',
        { name: '입고' }
      )
    );
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(before + 1)
    );
    expect(
      new Set(posts(calls, '/inbound/simple').map((c) => c.idempotencyKey)).size
    ).toBe(1);
  });

  it.each([
    ['로그인 갱신이 안 되면', () => new Error('token refresh failed')],
    ['로그인이 끝났으면', () => new ApiError('GET → 401', 401)],
    ['서버 오류면', () => new ApiError('GET → 500', 500)],
  ])('상품을 찾을 때 %s 스캔을 버리지 않는다', async (_, failure) => {
    const store = newStore();
    let broken = true;
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (broken && call.path.startsWith('/inventory/skus?barcode='))
          throw failure();

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    scanIn(box, '8801');
    const again = await within(box).findByRole('button', { name: '다시 확인' });
    expect(await saved(store)).toHaveLength(1);

    broken = false;
    fireEvent.click(again);
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(1)
    );
    await waitFor(async () => expect(await saved(store)).toEqual([]));
  });

  it('바코드가 틀렸다는 답이면 알리고 버린 뒤 다음 스캔을 이어 간다', async () => {
    const store = newStore();
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (call.path.startsWith('/inventory/skus?barcode=777'))
          throw new ApiError('GET → 400', 400, 'BAD_REQUEST');

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    scanIn(box, '777');
    scanIn(box, '8801');

    expect(
      await within(box).findByText(/상품을 찾지 못해 입고하지 않았어요 777/)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(1)
    );
    expect(within(box).queryByRole('button', { name: '다시 확인' })).toBeNull();
  });

  it('다시 열었을 때 앞선 입고의 결과를 모르면 선반을 정하지 않고 기다린다', async () => {
    const store = newStore();
    await beginOp(store, 'typed', 'w-1');
    await store.finish('typed', 'uncertain');
    await store.draft(SCANS, () => [{ id: 'scan-1', data: EVENT }]);
    let usual: Partial<StockSku> = { usualShelfId: null };
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku(FRESH)], (call) =>
        call.path === STOCK ? stock(usual) : undefined
      ),
    });

    const again = await within(box).findByRole('button', { name: '다시 확인' });
    expect((await saved(store))?.[0].data.line).toBeUndefined();
    expect(posts(calls, '/inbound/simple')).toEqual([]);

    await store.finish('typed', 'confirmed', OK);
    usual = { usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' };
    fireEvent.click(again);

    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    expect(bodies(calls)[0].items).toEqual([
      { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
    ]);
  });

  it('선반을 정하는 사이 다른 앱이 같은 스캔을 보냈으면 저장된 내용 그대로 다시 보낸다', async () => {
    const store = newStore();
    await store.draft(SCANS, () => [
      { id: 'scan-1', data: { ...EVENT, line: LINE } },
    ]);
    let isFirst = true;
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (call.path !== STOCK) return undefined;

        const answer = stock({
          usualShelfId: 'loc-z',
          usualShelfCode: 'Z-02-09',
        });

        if (!isFirst) return answer;

        isFirst = false;

        return beginOp(store, 'scan-1', 'w-1')
          .then(() => store.finish('scan-1', 'confirmed', OK))
          .then(() => answer);
      }),
    });

    expect(
      await within(box).findByText('화이트 1개 → D-04-12')
    ).toBeInTheDocument();
    await waitFor(async () => expect(await saved(store)).toEqual([]));
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('다시 재생된 스캔의 재고를 읽지 못하면 더하지 않고 알린다', async () => {
    const store = newStore();
    await beginOp(store, 'scan-1', 'w-1');
    await store.finish('scan-1', 'confirmed', OK);
    await store.draft(SCANS, () => [
      { id: 'scan-1', data: { ...EVENT, line: LINE } },
    ]);
    const { box } = await open('입고', {
      store,
      reply: shelfReply([sku({ onHandQuantity: 8 })], (call) => {
        if (call.path === STOCK) throw new Error('GET → 500');

        return undefined;
      }),
    });

    expect(
      await within(box).findByText(
        '화이트 1개 → D-04-12 · 현재재고를 확인하지 못했어요'
      )
    ).toBeInTheDocument();
    expect(within(box).getAllByText('8 개').length).toBeGreaterThan(0);
    expect(within(box).queryByText('9 개')).toBeNull();
  });

  it('인쇄대기에 넣기 시작했다고 저장하는 사이 창이 사라지면 넣지 않는다', async () => {
    const store = newStore();
    await beginOp(store, 'scan-1', 'w-1');
    await store.finish('scan-1', 'confirmed', OK);
    await store.draft(SCANS, () => [
      { id: 'scan-1', data: { ...EVENT, line: LINE } },
    ]);
    const claimed = gate();
    let claiming = false;
    const { draft } = store;
    const slow: Store = {
      ...store,
      async draft<T>(id: string, update?: (previous: T | undefined) => T) {
        const result = await draft<T>(id, update);

        if (JSON.stringify(result ?? null).includes('"labelled":true')) {
          claiming = true;
          await claimed.wait;
        }

        return result;
      },
    };
    const { calls, unmount } = await open('입고', {
      store: slow,
      reply: shelfReply([sku()]),
    });
    await waitFor(() => expect(claiming).toBe(true));
    unmount();
    claimed.open();
    await settle();

    expect(labels(calls)).toEqual([]);
    expect((await saved(store))?.[0].data.labelled).toBe(true);
  });

  it('다른 창고 입고의 결과를 모르는 것은 지금 보내는 스캔을 두고 닫을 까닭이 아니다', async () => {
    const store = newStore();
    await beginOp(store, 'other', 'w-2');
    await store.finish('other', 'uncertain');
    const sending = gate();
    const { calls, box } = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (call.path === '/inbound/simple') return sending.wait.then(() => OK);

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    scanIn(box, '8801');
    await waitFor(() =>
      expect(posts(calls, '/inbound/simple')).toHaveLength(1)
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      await within(box).findByText(/찍은 바코드를 입고하는 중이에요/)
    ).toBeInTheDocument();
    sending.open();
    await waitFor(async () => expect(await saved(store)).toEqual([]));
  });

  it('사라진 창의 늦은 조회가 다시 연 창이 정한 선반을 바꾸지 않는다', async () => {
    const store = newStore();
    const lookup = gate();
    const old = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) =>
        call.path === STOCK
          ? lookup.wait.then(() => stock({ usualShelfId: null }))
          : undefined
      ),
    });
    scanIn(old.box, '8801');
    await waitFor(() =>
      expect(old.calls.some((c) => c.path === STOCK)).toBe(true)
    );
    old.unmount();

    const now = await open('입고', {
      store,
      reply: shelfReply([sku()], (call) => {
        if (call.path === '/inbound/simple')
          throw new NetworkError(new Error('timeout'));

        return call.path === STOCK ? usualD() : undefined;
      }),
    });
    await waitFor(() =>
      expect(posts(now.calls, '/inbound/simple').length).toBeGreaterThan(0)
    );
    lookup.open();
    await settle();

    expect((await saved(store))?.[0].data.line).toMatchObject({
      shelf: { id: 'loc-d' },
    });
    expect(posts(old.calls, '/inbound/simple')).toEqual([]);
  });

  it('개별입고가 선반을 정하는 중에 찍은 바코드는 그 입고가 끝난 뒤 선반을 읽는다', async () => {
    const sending = gate();
    let remembered = false;
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(FRESH)], (call) => {
        if (call.path === '/inbound/simple')
          return sending.wait.then(() => {
            remembered = true;

            return OK;
          });
        if (call.path === STOCK)
          return stock(
            remembered
              ? { usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' }
              : { usualShelfId: null }
          );

        return undefined;
      }),
    });
    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '1');
    submit(box);
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));

    scanIn(box, '8801');
    await settle();
    sending.open();

    await waitFor(() => expect(bodies(calls)).toHaveLength(2));
    expect(bodies(calls)[1].items).toEqual([
      { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
    ]);
  });
});

describe('입고 도중 바뀌는 것', () => {
  function OtherWarehouse() {
    const { setWarehouse } = useWarehouse();

    return (
      <button
        type="button"
        onClick={() => setWarehouse({ id: 'w-2', name: '둘째 창고' })}
      >
        둘째 창고로
      </button>
    );
  }

  const isSearch = (call: Call) =>
    call.path.startsWith('/locations/warehouses/w-1?') &&
    call.path.includes('search=') &&
    call.path.includes('limit=100');

  it('위치 칸에서 바로 입고하기를 눌러도 같은 번호를 한 번만 찾고 한 번 입고한다', async () => {
    const search = gate();
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku()], (call) =>
        isSearch(call)
          ? search.wait.then(() => ({ items: SHELVES, total: SHELVES.length }))
          : undefined
      ),
    });
    fill(box, '화이트 입고수량', '2');
    const shelf = fill(box, '화이트 위치', 'z-02-09');
    const button = within(box).getByRole('button', { name: '입고하기' });

    fireEvent.pointerDown(button);
    fireEvent.mouseDown(button);
    act(() => button.focus());
    fireEvent.mouseUp(button);
    fireEvent.click(button);
    expect(shelf).not.toHaveFocus();
    search.open();

    await within(box).findByText('화이트 2개 → Z-02-09');
    expect(calls.filter(isSearch)).toHaveLength(1);
    expect(bodies(calls)).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 2, locationId: 'loc-z' }],
      },
    ]);
  });

  it.each([
    ['화이트 입고수량', '9'],
    ['화이트 위치', 'D-04-12'],
    ['작업메모', '바꿈'],
  ])(
    '선반을 확인하는 사이 %s 를 고치면 입고하지 않는다',
    async (label, next) => {
      const search = gate();
      const { calls, box } = await open('입고', {
        reply: shelfReply([sku()], (call) =>
          isSearch(call)
            ? search.wait.then(() => ({
                items: SHELVES,
                total: SHELVES.length,
              }))
            : undefined
        ),
      });
      fill(box, '화이트 입고수량', '2');
      fill(box, '화이트 위치', 'Z-02-09');
      submit(box);
      fill(box, label, next);
      search.open();

      expect(
        await within(box).findByText(/확인하는 사이 내용이 바뀌어/)
      ).toBeInTheDocument();
      expect(within(box).getByLabelText(label)).toHaveValue(next);
      expect(posts(calls, '/inbound/simple')).toEqual([]);
    }
  );

  it('없는 번호를 확인하는 사이 고치면 고친 칸을 틀렸다고 하지 않는다', async () => {
    const search = gate();
    const { box } = await open('입고', {
      reply: shelfReply([sku()], (call) =>
        isSearch(call)
          ? search.wait.then(() => ({ items: [], total: 0 }))
          : undefined
      ),
    });
    fill(box, '화이트 입고수량', '2');
    const shelf = fill(box, '화이트 위치', 'Z-09-09');
    submit(box);
    fill(box, '화이트 위치', 'z');
    search.open();

    await within(box).findByText(/확인하는 사이 내용이 바뀌어/);
    expect(shelf).not.toBeInvalid();
  });

  it('입고하는 사이 새로 넣은 수량과 선반은 지우지 않는다', async () => {
    const sending = gate();
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku()], (call) =>
        call.path === '/inbound/simple'
          ? sending.wait.then(() => ({}))
          : undefined
      ),
    });
    fill(box, '화이트 입고수량', '2');
    submit(box);
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));

    fill(box, '화이트 위치', 'z');
    fill(box, '화이트 입고수량', '9');
    sending.open();

    await within(box).findByText('화이트 2개 → D-04-12');
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('9');
    expect(within(box).getByLabelText('화이트 위치')).toHaveValue('z');
  });

  it('창고가 바뀌면 앞 창고의 상품과 선반을 버리고, 확인하던 입고도 보내지 않는다', async () => {
    const search = gate();
    const { calls, box } = await open('입고', {
      beside: <OtherWarehouse />,
      reply: shelfReply([sku()], (call) =>
        isSearch(call)
          ? search.wait.then(() => ({ items: SHELVES, total: SHELVES.length }))
          : undefined
      ),
    });
    fill(box, '화이트 입고수량', '2');
    fill(box, '화이트 위치', 'Z-02-09');
    submit(box);
    fireEvent.click(screen.getByRole('button', { name: '둘째 창고로' }));
    await act(async () => {
      search.open();
      await new Promise((done) => setTimeout(done, 20));
    });

    const now = screen.getByRole('dialog', { name: '상품 입고' });
    expect(within(now).getByText('둘째 창고')).toBeInTheDocument();
    expect(within(now).getByText('상품명을 검색해 주세요')).toBeInTheDocument();
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('기억된 선반을 다시 읽는 동안 선반을 비우고 또 입고하면 다 읽을 때까지 기다려 판단한다', async () => {
    const reread = gate();
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(FRESH)], (call) =>
        call.path === STOCK
          ? reread.wait.then(() =>
              stock({ usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' })
            )
          : undefined
      ),
    });
    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '1');
    submit(box);
    await within(box).findByText('화이트 1개 → Z-02-09');

    const shelf = fill(box, '화이트 위치', '');
    fill(box, '화이트 입고수량', '4');
    submit(box);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(posts(calls, '/inbound/simple')).toHaveLength(1);
    reread.open();

    expect(await within(box).findByText(/넣을 선반을/)).toBeInTheDocument();
    expect(posts(calls, '/inbound/simple')).toHaveLength(1);
    expect(shelf).toHaveValue('');
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('4');
  });

  it('앞 상품을 확인하는 사이 다시 읽기가 끝나도 비운 선반을 정해진 선반이 없는 것으로 보지 않는다', async () => {
    const reread = gate();
    const search = gate();
    const { calls, box } = await open('입고', {
      reply: shelfReply(
        [sku({ skuId: 'sku-2', skuName: '블랙' }), sku(FRESH)],
        (call) => {
          if (call.path === STOCK)
            return reread.wait.then(() =>
              stock({ usualShelfId: 'loc-z', usualShelfCode: 'Z-02-09' })
            );
          if (call.path.includes('search=D-04-12'))
            return search.wait.then(() => ({
              items: SHELVES,
              total: SHELVES.length,
            }));

          return undefined;
        }
      ),
    });
    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '1');
    submit(box);
    await within(box).findByText('화이트 1개 → Z-02-09');

    fill(box, '화이트 위치', '');
    fill(box, '화이트 입고수량', '4');
    fill(box, '블랙 위치', 'D-04-12');
    fill(box, '블랙 입고수량', '1');
    submit(box);
    reread.open();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    search.open();

    expect(await within(box).findByText(/넣을 선반을/)).toBeInTheDocument();
    expect(posts(calls, '/inbound/simple')).toHaveLength(1);
  });

  it('기억됐는지 다시 읽지 못하면 다음 입고 때 다시 읽고, 그래도 모르면 입고하지 않는다', async () => {
    const { calls, box } = await open('입고', {
      reply: shelfReply([sku(FRESH)], (call) => {
        if (call.path === STOCK) throw new Error('GET → 500');

        return undefined;
      }),
    });
    fill(box, '화이트 위치', 'Z-02-09');
    fill(box, '화이트 입고수량', '1');
    submit(box);
    await within(box).findByText('화이트 1개 → Z-02-09');
    expect(
      await within(box).findByText('정해진 선반을 읽지 못했어요')
    ).toBeInTheDocument();

    fill(box, '화이트 입고수량', '1');
    submit(box);

    expect(
      await within(box).findByText(/정해진 선반을 읽지 못해 입고하지 않았어요/)
    ).toBeInTheDocument();
    expect(within(box).getByLabelText('화이트 위치')).toBeInvalid();
    expect(posts(calls, '/inbound/simple')).toHaveLength(1);
  });

  describe('인쇄대기 창에서 같은 상품을 입고하면', () => {
    const queued = {
      id: 'q1',
      skuId: 'sku-1',
      skuCode: 'C-1',
      barcode: null,
      productName: '펜슬',
      optionName: '화이트',
      supplierName: null,
      received: false,
      copies: 2,
      deleted: false,
      createdAt: '2026-12-21T00:00:00.000Z',
      ...FRESH,
      landed: null,
    };
    const receiveFromQueue = async (
      box: HTMLElement,
      calls: Call[],
      shelf: string
    ) => {
      fireEvent.click(
        within(box).getByRole('button', { name: '바코드 인쇄대기 목록' })
      );
      const list = await screen.findByRole('dialog', {
        name: '인쇄대기 목록 1줄',
      });
      fill(list, '펜슬 화이트 선반', shelf);
      const go = within(list).getByRole('button', {
        name: '미입고 1줄 입고하기',
      });
      await waitFor(() => expect(go).toBeEnabled());
      fireEvent.click(go);
      await within(list).findByText(/^미입고 1줄 입고 · 선반 1줄/);
      expect(posts(calls, '/inventory/label-queue/receive')).toHaveLength(1);
      await waitFor(() =>
        expect(within(list).getByRole('button', { name: '닫기' })).toBeEnabled()
      );
      fireEvent.click(within(list).getByRole('button', { name: '닫기' }));
    };
    const withQueue = (readStock: () => unknown) =>
      shelfReply([sku(FRESH)], (call) => {
        if (call.path.startsWith('/inventory/label-queue?'))
          return { lines: [queued] };
        if (call.path === '/inventory/label-queue/receive')
          return { received: 1, lineIds: ['q1'] };
        if (call.path === STOCK) return readStock();

        return undefined;
      });
    let received = false;
    const readStock = () =>
      received
        ? {
            ...stock({
              usualShelfId: 'loc-z',
              usualShelfCode: 'Z-02-09',
              canRememberUsual: false,
            }),
            details: [
              {
                locationId: 'loc-z',
                locationCode: 'Z-02-09',
                stockState: 'ON_HAND',
                quantity: 5,
              },
            ],
          }
        : stock(FRESH);

    it('정해진 선반과 재고를 다시 읽고, 넣던 수량으로 그 선반에 입고한다', async () => {
      received = false;
      const { calls, box } = await open('입고', {
        reply: withQueue(readStock),
      });
      fill(box, '화이트 입고수량', '4');
      received = true;
      await receiveFromQueue(box, calls, 'Z-02-09');

      await waitFor(() =>
        expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09')
      );
      expect(within(box).getAllByText('5 개').length).toBeGreaterThan(0);
      expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('4');
      submit(box);

      await within(box).findByText('화이트 4개 → Z-02-09');
      expect(bodies(calls)[0].items).toEqual([
        { skuId: 'sku-1', quantity: 4, locationId: 'loc-z' },
      ]);
    });

    const settleReads = () =>
      act(() => new Promise<void>((done) => setTimeout(done, 30)));

    it.each([
      ['성공해도', false],
      ['실패해도', true],
    ])(
      '먼저 떠난 선반 읽기가 나중에 %s 새로 읽은 선반을 덮지 않는다',
      async (_, fails) => {
        const slow = gate();
        let isSlow = false;
        let isChanged = false;
        const { calls, box } = await open('입고', {
          reply: withQueue(async () => {
            if (isChanged)
              return stock({
                usualShelfId: 'loc-z',
                usualShelfCode: 'Z-02-09',
                canRememberUsual: false,
              });

            if (!isSlow) return stock(FRESH);

            await slow.wait;

            if (fails) throw new Error('GET → 500');

            return stock({
              usualShelfId: 'loc-d',
              usualShelfCode: 'D-04-12',
              canRememberUsual: false,
            });
          }),
        });
        fill(box, '화이트 위치', 'D-04-12');
        fireEvent.blur(within(box).getByLabelText('화이트 위치'));
        await settleReads();
        isSlow = true;
        fill(box, '화이트 입고수량', '1');
        submit(box);
        await within(box).findByText(/화이트 1개 → D-04-12/);
        await settleReads();
        isChanged = true;
        await receiveFromQueue(box, calls, 'Z-02-09');
        await settleReads();

        await act(async () => slow.open());
        await waitFor(() =>
          expect(within(box).getByLabelText('화이트 위치')).toHaveValue(
            'Z-02-09'
          )
        );
        fill(box, '화이트 입고수량', '4');
        submit(box);
        await within(box).findByText('화이트 4개 → Z-02-09');
      }
    );

    it.each([
      ['성공해도', false],
      ['실패해도', true],
    ])(
      '먼저 떠난 선반 읽기가 나중에 %s 그 뒤에 같은 선반을 다시 적은 것은 남긴다',
      async (_, fails) => {
        const slow = gate();
        let isSlow = false;
        let isChanged = false;
        const { calls, box } = await open('입고', {
          reply: withQueue(async () => {
            if (isChanged)
              return stock({
                usualShelfId: 'loc-z',
                usualShelfCode: 'Z-02-09',
                canRememberUsual: false,
              });

            if (!isSlow) return stock(FRESH);

            await slow.wait;

            if (fails) throw new Error('GET → 500');

            return stock({
              usualShelfId: 'loc-d',
              usualShelfCode: 'D-04-12',
              canRememberUsual: false,
            });
          }),
        });
        fill(box, '화이트 위치', 'D-04-12');
        fireEvent.blur(within(box).getByLabelText('화이트 위치'));
        await settleReads();
        isSlow = true;
        fill(box, '화이트 입고수량', '1');
        submit(box);
        await within(box).findByText(/화이트 1개 → D-04-12/);
        await settleReads();
        isChanged = true;
        await receiveFromQueue(box, calls, 'Z-02-09');
        await settleReads();
        fill(box, '화이트 위치', '');
        fill(box, '화이트 위치', 'D-04-12');
        fireEvent.blur(within(box).getByLabelText('화이트 위치'));
        await within(box).findByText('원래 선반 Z-02-09');
        await settleReads();

        await act(async () => slow.open());
        await settleReads();

        expect(within(box).getByLabelText('화이트 위치')).toHaveValue(
          'D-04-12'
        );
        fill(box, '화이트 입고수량', '4');
        submit(box);
        await within(box).findByText('화이트 4개 → D-04-12');
      }
    );

    it('직접 적은 선반은 그대로 둔다', async () => {
      received = false;
      const { calls, box } = await open('입고', {
        reply: withQueue(readStock),
      });
      fill(box, '화이트 위치', 'D-04-12');
      received = true;
      await receiveFromQueue(box, calls, 'Z-02-09');

      expect(
        await within(box).findByText('원래 선반 Z-02-09')
      ).toBeInTheDocument();
      expect(within(box).getByLabelText('화이트 위치')).toHaveValue('D-04-12');
    });

    it('다시 읽지 못하면 알리고 입고하지 않는다', async () => {
      received = false;
      const { calls, box } = await open('입고', {
        reply: withQueue(() => {
          if (received) throw new Error('GET → 500');

          return readStock();
        }),
      });
      fill(box, '화이트 입고수량', '4');
      received = true;
      await receiveFromQueue(box, calls, 'Z-02-09');

      expect(
        await within(box).findByText('정해진 선반을 읽지 못했어요')
      ).toBeInTheDocument();
      submit(box);
      expect(
        await within(box).findByText(
          /정해진 선반을 읽지 못해 입고하지 않았어요/
        )
      ).toBeInTheDocument();
      expect(posts(calls, '/inbound/simple')).toEqual([]);
      expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('4');
    });
  });

  describe('인쇄대기 창에서 보낸 입고의 결과를 아직 모르면', () => {
    const BLOCKED = /결과를 아직 몰라 입고하지 않았어요/;
    const late = async (
      mode: '입고' | '출고',
      opts: {
        settled?: () => unknown;
        skus?: StockSku[];
        firstRead?: () => unknown;
        onRead?: () => void;
      } = {}
    ) => {
      const waiting = gate();
      let firstRead = opts.firstRead;
      const state = { received: false };
      const view = await open(mode, {
        store: createOperationStore(crypto.randomUUID()),
        reply: shelfReply(
          opts.skus ?? [sku({ ...FRESH, barcodes: ['8801'] })],
          (call) => {
            if (call.path.startsWith('/inventory/label-queue?'))
              return {
                lines: [
                  {
                    id: 'q1',
                    skuId: 'sku-1',
                    skuCode: 'C-1',
                    barcode: null,
                    productName: '펜슬',
                    optionName: '화이트',
                    supplierName: null,
                    received: false,
                    copies: 2,
                    deleted: false,
                    createdAt: '2026-12-21T00:00:00.000Z',
                    ...FRESH,
                    landed: null,
                  },
                ],
              };
            if (call.path === '/inventory/label-queue/receive') {
              return waiting.wait.then(() => {
                const answer = opts.settled?.();
                state.received = true;

                return answer ?? { received: 1, lineIds: ['q1'] };
              });
            }
            if (call.path === STOCK) {
              const first = firstRead;
              firstRead = undefined;
              opts.onRead?.();

              if (first) return first();

              return stock(
                state.received
                  ? {
                      usualShelfId: 'loc-z',
                      usualShelfCode: 'Z-02-09',
                      canRememberUsual: false,
                    }
                  : FRESH
              );
            }

            return undefined;
          }
        ),
      });
      fireEvent.click(
        within(view.box).getByRole('button', { name: '바코드 인쇄대기 목록' })
      );
      const list = await screen.findByRole('dialog', {
        name: '인쇄대기 목록 1줄',
      });
      const send = async () => {
        fireEvent.click(
          within(list).getByRole('button', { name: '미입고 1줄 입고하기' })
        );
        await waitFor(() =>
          expect(
            posts(view.calls, '/inventory/label-queue/receive')
          ).toHaveLength(1)
        );
      };

      return { ...view, list, waiting, send };
    };

    it('그 상품은 입고하지 않고, 결과가 오면 선반을 다시 읽어 넣던 수량으로 입고한다', async () => {
      const { calls, box, waiting, send } = await late('입고');
      fill(box, '화이트 입고수량', '4');
      await send();

      submit(box);
      expect(await within(box).findByText(BLOCKED)).toBeInTheDocument();
      expect(posts(calls, '/inbound/simple')).toEqual([]);
      expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('4');

      await act(async () => waiting.open());
      await waitFor(() =>
        expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09')
      );
      submit(box);

      await within(box).findByText('화이트 4개 → Z-02-09');
      expect(bodies(calls).map((b) => b.items)).toEqual([
        [{ skuId: 'sku-1', quantity: 4, locationId: 'loc-z' }],
      ]);
    });

    it.each([
      ['성공해도', false],
      ['실패해도', true],
    ])(
      '입고하려고 선반을 읽는 사이 정해진 선반이 바뀌면 옛 읽기가 %s 입고하지 않고, 다시 누르면 새 선반에 넣는다',
      async (_, fails) => {
        const slow = gate();
        let reads = 0;
        const { calls, box, list, waiting, send } = await late('입고', {
          skus: [sku({ usualShelfId: undefined })],
          firstRead: async () => {
            await slow.wait;

            if (fails) throw new Error('GET → 500');

            return stock(FRESH);
          },
          onRead: () => (reads += 1),
        });
        fill(box, '화이트 입고수량', '4');
        submit(box);
        await waitFor(() => expect(reads).toBe(1));
        await send();
        await act(async () => waiting.open());
        await within(list).findByText(/^미입고 1줄 입고 ·/);

        await act(async () => slow.open());

        expect(
          await within(box).findByText(/확인하는 사이 내용이 바뀌어/)
        ).toBeInTheDocument();
        expect(posts(calls, '/inbound/simple')).toEqual([]);
        await waitFor(() =>
          expect(within(box).getByLabelText('화이트 위치')).toHaveValue(
            'Z-02-09'
          )
        );
        submit(box);
        await within(box).findByText('화이트 4개 → Z-02-09');
      }
    );

    it('거절되면 풀려서 바로 입고할 수 있고, 적은 선반은 남는다', async () => {
      const { calls, box, list, waiting, send } = await late('입고', {
        settled: () => {
          throw new ApiError('changed', 409, 'LABEL_QUEUE_CHANGED');
        },
      });
      fill(box, '화이트 입고수량', '4');
      fill(box, '화이트 위치', 'D-04-12');
      await send();
      submit(box);
      await within(box).findByText(BLOCKED);

      await act(async () => waiting.open());
      await within(list).findByText(/인쇄대기 매수가 바뀌었어요/);
      expect(within(box).getByLabelText('화이트 위치')).toHaveValue('D-04-12');
      submit(box);

      await waitFor(() =>
        expect(posts(calls, '/inbound/simple')).toHaveLength(1)
      );
      expect(bodies(calls)[0].items).toEqual([
        {
          skuId: 'sku-1',
          quantity: 4,
          locationId: 'loc-d',
          rememberAsUsual: true,
        },
      ]);
    });

    it('바코드로 찍은 그 상품도 멈춰 두고, 결과를 안 뒤 다시 확인하면 정해진 선반에 넣는다', async () => {
      const { calls, box, list, waiting, send } = await late('입고');
      await send();
      fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));
      const input = within(box).getByLabelText('바코드 번호');
      fireEvent.change(input, { target: { value: '8801' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      const again = await within(box).findByRole('button', {
        name: '다시 확인',
      });
      expect(posts(calls, '/inbound/simple')).toEqual([]);

      await act(async () => waiting.open());
      await within(list).findByText(/^미입고 1줄 입고 ·/);
      fireEvent.click(again);

      await waitFor(() =>
        expect(posts(calls, '/inbound/simple')).toHaveLength(1)
      );
      expect(bodies(calls)[0].items).toEqual([
        { skuId: 'sku-1', quantity: 1, locationId: 'loc-z' },
      ]);
    });

    it('출고 창은 인쇄대기 입고로 재고를 다시 읽지 않는다', async () => {
      const { calls, list, waiting, send } = await late('출고');
      const reads = () => calls.filter((c) => c.path === STOCK).length;
      const before = reads();
      await send();
      await act(async () => waiting.open());
      await within(list).findByText(/^미입고 1줄 입고 ·/);
      await act(() => new Promise<void>((done) => setTimeout(done, 20)));

      expect(reads()).toBe(before);
    });
  });

  describe('인쇄대기 입고와 바코드로 찍은 입고가 겹치면', () => {
    const SCANS = 'worker:scan:stock-inbound:w-1';
    const RECEIVE = '/inventory/label-queue/receive';
    const BLOCKED = /결과를 아직 몰라 입고하지 않았어요/;
    const Z = {
      usualShelfId: 'loc-z',
      usualShelfCode: 'Z-02-09',
      canRememberUsual: false,
    };
    const EVENT = {
      warehouseId: 'w-1',
      code: '8801',
      quantity: '1',
      memo: '',
      toQueue: false,
    };
    const LINE = { skuId: 'sku-1', name: '화이트', quantity: 1, memo: '' };
    const queueLine = (n: number, optionName: string) => ({
      id: `q${n}`,
      skuId: `sku-${n}`,
      skuCode: `C-${n}`,
      barcode: null,
      productName: '펜슬',
      optionName,
      supplierName: null,
      received: false,
      copies: 2,
      deleted: false,
      createdAt: '2026-12-21T00:00:00.000Z',
      ...FRESH,
      landed: null,
    });
    type Store = ReturnType<typeof createOperationStore>;
    let runtime: WorkRuntime | null = null;

    function TakeRuntime() {
      runtime = useWorkRuntime();

      return null;
    }

    const down = () => {
      throw new NetworkError(new Error('timeout'));
    };
    const start = async (store: Store) => {
      const state = {
        lines: [queueLine(1, '화이트')],
        known: new Set<string>(),
        receive: (() => ({ received: 1, lineIds: [] })) as () => unknown,
      };
      const view = await open('입고', {
        store,
        beside: <TakeRuntime />,
        reply: shelfReply(
          [
            sku({ ...FRESH, barcodes: ['8801'] }),
            sku({ ...FRESH, skuId: 'sku-2', skuName: '블랙', skuCode: 'C-2' }),
          ],
          (call) => {
            if (call.path.startsWith('/inventory/label-queue?'))
              return { lines: state.lines };
            if (call.path === RECEIVE) return state.receive();

            const at = /^\/inventory\/stocks\/sku\/([^/]+)\/warehouse/.exec(
              call.path
            );

            return at ? stock(state.known.has(at[1]) ? Z : FRESH) : undefined;
          }
        ),
      });

      return { ...view, state };
    };
    const openList = async (box: HTMLElement) => {
      fireEvent.click(
        within(box).getByRole('button', { name: '바코드 인쇄대기 목록' })
      );

      return screen.findByRole('dialog', { name: /^인쇄대기 목록 \d+줄/ });
    };
    const send = async (list: HTMLElement, calls: Call[]) => {
      const before = posts(calls, RECEIVE).length;
      const button = within(list).getByRole('button', {
        name: '미입고 1줄 입고하기',
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() =>
        expect(posts(calls, RECEIVE).length).toBeGreaterThan(before)
      );
    };
    const closeBox = async (box: HTMLElement) => {
      const button = within(box).getByRole('button', { name: /^닫기/ });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(box).not.toBeInTheDocument());
    };
    /** 결과를 모르는 인쇄대기 입고를 남기고 두 창을 모두 닫는다 */
    const leaveUnknown = async (view: Awaited<ReturnType<typeof start>>) => {
      view.state.receive = down;
      const list = await openList(view.box);
      await send(list, view.calls);
      await waitFor(() => expect(posts(view.calls, RECEIVE)).toHaveLength(4));
      await closeBox(list);
      await closeBox(view.box);
    };
    const reopen = async () => {
      fireEvent.click(
        within(screen.getByRole('region', { name: '재고 목록' })).getByRole(
          'button',
          { name: '입고' }
        )
      );

      return screen.findByRole('dialog', { name: '상품 입고' });
    };
    const scan = (box: HTMLElement) => {
      fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));
      const bar = within(box).getByLabelText('바코드 번호');
      fireEvent.change(bar, { target: { value: '8801' } });
      fireEvent.keyDown(bar, { key: 'Enter' });
    };
    const items = (calls: Call[]) => bodies(calls).map((b) => b.items);
    const toZ = [[{ skuId: 'sku-1', quantity: 1, locationId: 'loc-z' }]];

    it('화면을 떠났다 와도 남은 인쇄대기 입고가 풀릴 때까지 입고하지 않고, 풀리면 선반을 다시 읽는다', async () => {
      const store = createOperationStore(crypto.randomUUID());
      await store.begin({
        id: 'left',
        scope: 'worker',
        resource: `${RECEIVE}:w-1`,
        path: RECEIVE,
        method: 'POST',
        bodyJson: JSON.stringify({ ids: ['q1'], warehouseId: 'w-1' }),
        createdAt: Date.now(),
      });
      await store.finish('left', 'uncertain');
      const { calls, box, state } = await start(store);
      await act(async () => void (await runtime?.runner.recheck([])));
      fill(box, '화이트 입고수량', '4');

      submit(box);
      await within(box).findByText(/결과를 아직 몰라 입고하지 않았어요/);
      expect(posts(calls, '/inbound/simple')).toEqual([]);

      state.known.add('sku-1');
      await act(async () => void (await runtime?.runner.recheck(['left'])));
      await waitFor(() =>
        expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09')
      );
      submit(box);
      await within(box).findByText('화이트 4개 → Z-02-09');
    });

    it('되살린 스캔이 보낸 적 없으면 결과를 알 때까지 멈추고, 저장된 선반을 버리고 다시 정한다', async () => {
      const store = createOperationStore(crypto.randomUUID());
      const view = await start(store);
      await leaveUnknown(view);
      await store.draft(SCANS, () => [
        { id: 'scan-1', data: { ...EVENT, line: LINE } },
      ]);

      const box = await reopen();
      const again = await within(box).findByRole('button', {
        name: '다시 확인',
      });
      expect(within(box).getByText(BLOCKED)).toBeInTheDocument();
      expect(items(view.calls)).toEqual([]);

      view.state.receive = () => ({ received: 1, lineIds: [] });
      view.state.known.add('sku-1');
      await act(() => runtime!.runner.retryPending());
      fireEvent.click(again);

      await waitFor(() => expect(items(view.calls)).toEqual(toZ));
      expect(posts(view.calls, '/inbound/simple')[0].idempotencyKey).toBe(
        'scan-1'
      );
    });

    it('되살린 스캔을 이미 보냈으면 처음 본문과 키 그대로 결과를 확인한다', async () => {
      const store = createOperationStore(crypto.randomUUID());
      const view = await start(store);
      await leaveUnknown(view);
      const body = {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 1, locationId: 'loc-d' }],
        idempotencyKey: 'scan-1',
        contractVersion: 2,
      };
      await store.begin({
        id: 'scan-1',
        scope: 'worker',
        resource: '/inbound/simple:w-1',
        method: 'POST',
        path: '/inbound/simple',
        bodyJson: JSON.stringify({
          warehouseId: body.warehouseId,
          items: body.items,
          idempotencyKey: body.idempotencyKey,
          contractVersion: 2,
        }),
        createdAt: Date.now(),
      });
      await store.finish('scan-1', 'uncertain');
      await store.draft(SCANS, () => [
        {
          id: 'scan-1',
          data: {
            ...EVENT,
            line: { ...LINE, shelf: { id: 'loc-d', code: 'D-04-12' } },
          },
        },
      ]);

      await reopen();

      await waitFor(() =>
        expect(posts(view.calls, '/inbound/simple')).toHaveLength(1)
      );
      expect(posts(view.calls, '/inbound/simple')[0].body).toEqual(body);
    });

    it.each([
      ['보냈으면 멈추고, 결과를 안 뒤', false],
      ['보내고 입고까지 됐으면', true],
    ])(
      '찍은 상품을 저장하는 사이 인쇄대기 입고를 %s 정해진 선반을 다시 읽어 넣는다',
      async (_, settled) => {
        const store = createOperationStore(crypto.randomUUID());
        const saving = gate();
        const receiving = gate();
        let isSaving = false;
        const slow: Store = {
          ...store,
          async draft<T>(id: string, update?: (previous: T | undefined) => T) {
            const result = await store.draft<T>(id, update);

            if (
              !isSaving &&
              JSON.stringify(result ?? null).includes('"line":')
            ) {
              isSaving = true;
              await saving.wait;
            }

            return result;
          },
        };
        const { calls, box, state } = await start(slow);
        state.receive = () =>
          receiving.wait.then(() => {
            state.known.add('sku-1');

            return { received: 1, lineIds: [] };
          });
        const list = await openList(box);
        scan(box);
        await waitFor(() => expect(isSaving).toBe(true));
        await send(list, calls);
        const receive = async () => {
          await act(async () => receiving.open());
          await within(list).findByText(/^미입고 1줄 입고 ·/);
        };

        if (settled) {
          await receive();
          await act(async () => saving.open());
        } else {
          await act(async () => saving.open());
          const again = await within(box).findByRole('button', {
            name: '다시 확인',
          });
          expect(items(calls)).toEqual([]);
          await receive();
          fireEvent.click(again);
        }

        await waitFor(() => expect(items(calls)).toEqual(toZ));
      }
    );

    it('앞 입고의 결과가 뒤 입고를 보낸 다음에 와도 뒤 입고의 상품은 막힌 채로 있고, 앞 상품은 다시 읽는다', async () => {
      const store = createOperationStore(crypto.randomUUID());
      const { calls, box, state } = await start(store);
      state.receive = down;
      const first = await openList(box);
      await send(first, calls);
      await waitFor(() => expect(posts(calls, RECEIVE)).toHaveLength(4));
      await waitFor(async () =>
        expect((await store.pending('worker'))[0].status).toBe('uncertain')
      );
      await closeBox(first);

      const second = gate();
      state.lines = [queueLine(2, '블랙')];
      state.receive = () =>
        second.wait.then(() => {
          state.known.add('sku-2');

          return { received: 1, lineIds: [] };
        });
      const list = await openList(box);
      await within(list).findByText('블랙');
      state.known.add('sku-1');
      const [{ id }] = await store.pending('worker');
      await store.finish(id, 'confirmed', { received: 1, lineIds: [] });
      await send(list, calls);
      expect(within(box).getByLabelText('화이트 위치')).toHaveValue('');
      await act(async () => void (await runtime!.runner.recheck([id])));

      await waitFor(() =>
        expect(within(box).getByLabelText('화이트 위치')).toHaveValue('Z-02-09')
      );
      fill(box, '블랙 입고수량', '3');
      submit(box);
      expect(await within(box).findByText(BLOCKED)).toBeInTheDocument();
      expect(items(calls)).toEqual([]);

      await act(async () => second.open());
      await waitFor(() =>
        expect(within(box).getByLabelText('블랙 위치')).toHaveValue('Z-02-09')
      );
      submit(box);
      await waitFor(() =>
        expect(items(calls)).toEqual([
          [{ skuId: 'sku-2', quantity: 3, locationId: 'loc-z' }],
        ])
      );
    });
  });

  it('출고 창은 선반 만들기 권한을 읽지 않는다', async () => {
    const { calls } = await open('출고', { reply: shelfReply([sku()]) });

    expect(calls.some((c) => c.path === '/inventory/work-context')).toBe(false);
  });
});
