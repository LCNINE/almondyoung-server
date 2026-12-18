import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';

const twoOptions = group({
  skus: [
    sku(),
    sku({ skuId: 'sku-2', skuName: '블랙', skuCode: 'C-2', onHandQuantity: 0 }),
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

async function open(button: '입고' | '출고') {
  const view = renderStock(reply);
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
      await within(box).findByText('화이트 2개 입고했어요')
    ).toBeInTheDocument();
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

    expect(
      await within(box).findByText('화이트 2개 출고했어요')
    ).toBeInTheDocument();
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
      await within(box).findByText('화이트 3개 입고했어요')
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

    for (const label of ['작업구분', '차수', '작업처리여부', '창고'])
      expect(within(box).getByLabelText(label)).toBeDisabled();
    expect(within(box).getByLabelText('바코드 인쇄대기 추가')).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '상품 입고' })).toBeNull()
    );
    expect(router.state.location.pathname).toBe('/stock');
  });
});
