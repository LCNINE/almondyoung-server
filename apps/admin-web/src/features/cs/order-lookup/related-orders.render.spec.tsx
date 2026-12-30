/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCan } from '@/hooks/use-permission';
import { orderWorkViewClient } from '@/lib/api/domains/orders/order-work-view.client';
import { readRelatedOrders } from './related-orders.client';
import { RelatedOrders } from './related-orders';

jest.mock('@/hooks/use-permission', () => ({ useCan: jest.fn() }));
jest.mock('./related-orders.client', () => ({ readRelatedOrders: jest.fn() }));
jest.mock('@/lib/api/domains/orders/order-work-view.client', () => ({
  orderWorkViewClient: { batch: jest.fn() },
}));

const row = (id: string, matchedBy: 'customer' | 'phone') => ({
  salesOrderId: id,
  displayOrderNo: null,
  channelOrderId: id,
  salesChannel: 'naver',
  orderedAt: '2026-12-29T02:43:21.123456Z',
  totalAmount: null,
  phase: 'preparing' as const,
  sameAddress: false,
  matchedBy,
});

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RelatedOrders salesOrderId="order-a" />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  jest.mocked(useCan).mockReturnValue({ status: 'ready', allowed: true });
  jest.mocked(readRelatedOrders).mockReset();
  jest.mocked(orderWorkViewClient.batch).mockReset().mockResolvedValue([]);
});

it('주문 근거를 보이고 같은 화면의 주문 ID로 이동한다', async () => {
  jest.mocked(readRelatedOrders).mockResolvedValue({
    items: [row('order-b', 'phone'), row('order-c', 'customer')],
    nextCursor: null,
    phoneMatchUnavailable: null,
  });

  show();

  expect(await screen.findByText('주문자 연락처가 같음')).toBeTruthy();
  expect(screen.getByText('회원이 같음')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'order-b' }).getAttribute('href')
  ).toBe('?orderId=order-b');
});

it('자사몰·채널·수기 주문번호를 기존 CS 표기대로 보인다', async () => {
  jest.mocked(readRelatedOrders).mockResolvedValue({
    items: [
      {
        ...row('store', 'customer'),
        displayOrderNo: '3900',
        channelOrderId: 'order_01ABCDEFGHIJKLMNOPQRST',
      },
      { ...row('channel', 'phone'), channelOrderId: 'CHANNEL-42' },
      {
        ...row('manual', 'phone'),
        displayOrderNo: 'V-100',
        channelOrderId: '11111111-1111-4111-8111-111111111111:V-100',
      },
    ],
    nextCursor: null,
    phoneMatchUnavailable: null,
  });

  show();

  expect(
    await screen.findByRole('link', { name: '20261229-3900' })
  ).toBeTruthy();
  expect(screen.getByRole('link', { name: 'CHANNEL-42' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'V-100' })).toBeTruthy();
});

it('가려진 연락처의 안내와 회원 결과를 함께 보이고 커서로 더 읽는다', async () => {
  jest
    .mocked(readRelatedOrders)
    .mockResolvedValueOnce({
      items: [row('order-b', 'customer')],
      nextCursor: 'next',
      phoneMatchUnavailable: 'masked',
    })
    .mockResolvedValueOnce({
      items: [row('order-c', 'customer')],
      nextCursor: null,
      phoneMatchUnavailable: 'masked',
    });

  show();

  expect(
    await screen.findByText(/안심번호\(050\)이거나 일부가 가려져 있어/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
  await screen.findByRole('link', { name: 'order-c' });
  expect(jest.mocked(readRelatedOrders).mock.calls).toEqual([
    ['order-a', null],
    ['order-a', 'next'],
  ]);
});

it('권한 없음·읽기 실패를 빈 목록과 구별한다', async () => {
  jest.mocked(useCan).mockReturnValue({ status: 'ready', allowed: false });
  const view = show();
  expect(screen.getByRole('alert').textContent).toContain('주문 조회 권한');
  expect(readRelatedOrders).not.toHaveBeenCalled();

  view.unmount();
  jest.mocked(useCan).mockReturnValue({ status: 'ready', allowed: true });
  jest.mocked(readRelatedOrders).mockRejectedValueOnce(new Error('offline'));
  show();

  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('읽지 못했습니다')
  );
  expect(
    screen.queryByText('현재 기준으로 확인된 다른 주문이 없습니다.')
  ).toBeNull();
});

describe('셀메이트로 나간 다른 주문', () => {
  const work = (salesOrderId: string, trackingNos: string[]) =>
    ({
      salesOrderId,
      uploadedWaybills: trackingNos.map((trackingNo) => ({ trackingNo })),
    }) as never;
  const rowText = (id: string) =>
    screen.getByRole('link', { name: id }).closest('li')?.textContent;

  it('송장이 있으면 준비중이라고 하지 않고, 준비중인 주문만 송장을 읽는다', async () => {
    jest.mocked(readRelatedOrders).mockResolvedValue({
      items: [
        row('order-b', 'customer'),
        row('order-c', 'customer'),
        { ...row('order-d', 'customer'), phase: 'delivered' },
      ],
      nextCursor: null,
      phoneMatchUnavailable: null,
    });
    jest
      .mocked(orderWorkViewClient.batch)
      .mockResolvedValue([work('order-b', ['A']), work('order-c', [])]);

    show();

    await screen.findByText(
      /셀메이트로 나감 · 송장 1건 · 일부 상품만 나갔을 수 있음/
    );
    expect(rowText('order-b')).not.toContain('준비중');
    expect(rowText('order-c')).toMatch(/· 준비중회원이 같음$/);
    expect(rowText('order-d')).toContain('배송완료');
    expect(jest.mocked(orderWorkViewClient.batch).mock.calls).toEqual([
      [['order-b', 'order-c']],
    ]);
  });

  it('송장을 읽지 못했으면 준비중으로 단정하지 않고 주문은 남긴다', async () => {
    jest.mocked(readRelatedOrders).mockResolvedValue({
      items: [row('order-b', 'customer')],
      nextCursor: null,
      phoneMatchUnavailable: null,
    });
    jest
      .mocked(orderWorkViewClient.batch)
      .mockRejectedValue(new Error('offline'));

    show();

    await screen.findByText(/준비중 · 셀메이트 송장 조회 실패/);
    expect(screen.getByRole('link', { name: 'order-b' })).toBeTruthy();
  });
});
