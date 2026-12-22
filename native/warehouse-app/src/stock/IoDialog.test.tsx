import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DevicePrefs } from '../core/data/devicePrefs';
import { ApiError } from '../core/data/httpClient';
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
  opts: { reply?: Reply; prefs?: DevicePrefs } = {}
) {
  const view = renderStock(opts.reply ?? reply, { prefs: opts.prefs });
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

    expect(await within(box).findByText('화이트 2개')).toBeInTheDocument();
    const [inbound] = posts(calls, '/inbound/simple');
    expect(inbound.body).toMatchObject({
      warehouseId: 'w-1',
      items: [{ skuId: 'sku-1', quantity: 2, memo: '샘플' }],
    });
    expect(within(box).getByLabelText('화이트 입고수량')).toHaveValue('');
  });

  it('수량칸에 바코드가 찍히면 저장하지 않는다', async () => {
    const { calls, box } = await open('입고');

    fireEvent.change(within(box).getByLabelText('화이트 입고수량'), {
      target: { value: '88012345' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요'
    );
    expect(posts(calls, '/inbound/simple')).toEqual([]);
  });

  it('수량 없이 입고하면 수량을 넣어 달라고 한다', async () => {
    const { box } = await open('입고');

    fireEvent.click(within(box).getByRole('button', { name: '입고하기' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '입고수량을 넣어 주세요'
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

    expect(await within(box).findByText('화이트 3개')).toBeInTheDocument();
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

    expect(await within(box).findByText('화이트 20개')).toBeInTheDocument();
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
    await within(box).findByText('화이트 2개');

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
    await within(box).findByText('화이트 2개');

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
    await within(box).findByText('화이트 2개');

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
      '입고 완료화이트 2개'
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

  it('인쇄대기 매수는 한 줄 상한으로 잘라 다른 줄과 함께 쌓는다', async () => {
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
          { skuId: 'sku-2', copies: 2, received: true },
        ],
      })
    );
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
    await within(box).findByText('화이트 1개');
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
    await within(box).findByText('화이트 30개');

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
      await within(box).findByText('화이트 2개');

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

  it('바코드입고: 앞 바코드를 처리하는 중에 찍은 바코드는 칸을 비우고 다시 찍어 달라고 한다', async () => {
    const { box } = await open('입고');
    fireEvent.click(within(box).getByRole('tab', { name: '바코드입고' }));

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
