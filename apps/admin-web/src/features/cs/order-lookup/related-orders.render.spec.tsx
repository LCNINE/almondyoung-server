/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCan } from '@/hooks/use-permission';
import { readRelatedOrders } from './related-orders.client';
import { RelatedOrders } from './related-orders';

jest.mock('@/hooks/use-permission', () => ({ useCan: jest.fn() }));
jest.mock('./related-orders.client', () => ({ readRelatedOrders: jest.fn() }));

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
