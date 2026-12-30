/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { OrderBoxWaybills } from './order-box-waybills';

jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));

jest.mock('@/lib/services/users', () => ({
  useMyPermissions: () => ({
    data: { roles: [], permissions: new Set(['order.order.read']) },
    isError: false,
  }),
}));

const mockWorkView = jest.mocked(useOrderWorkView);

function show() {
  const client = new QueryClient();
  return render(<OrderBoxWaybills orderId="order-a" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function setWorkView(
  orders: Array<[string, Record<string, unknown>]>,
  ready: boolean
) {
  mockWorkView.mockReturnValue({
    works: new Map(orders),
    ready,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
}

beforeEach(() => mockWorkView.mockReset());

it('다중 상자의 현재 송장만 상자별로 표시한다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          boxes: [
            {
              shipmentId: 'box-1',
              status: 'shipped',
              otherOrders: true,
              waybill: {
                trackingNo: 'TRACK-ONE',
                carrier: 'HANJIN',
                status: 'used',
              },
            },
            {
              shipmentId: 'box-2',
              status: 'planned',
              otherOrders: false,
              waybill: {
                trackingNo: null,
                carrier: 'CJ',
                status: 'pending',
              },
            },
            {
              shipmentId: 'box-old',
              status: 'superseded',
              otherOrders: false,
              waybill: {
                trackingNo: 'OLD-TRACK',
                carrier: 'CJ',
                status: 'used',
              },
            },
            {
              shipmentId: 'box-canceled',
              status: 'canceled',
              otherOrders: false,
              waybill: {
                trackingNo: 'CANCELED-TRACK',
                carrier: 'CJ',
                status: 'used',
              },
            },
            {
              shipmentId: 'box-3',
              status: 'planned',
              otherOrders: false,
              waybill: {
                trackingNo: 'VOID-TRACK',
                carrier: 'CJ',
                status: 'voided',
              },
            },
          ],
          uploadedWaybills: [{ trackingNo: 'UNLINKED-UPLOAD', carrier: 'CJ' }],
        },
      ],
    ],
    true
  );

  show();

  const section = screen.getByRole('region', { name: '상자별 송장' });
  const rows = within(
    screen.getByRole('list', { name: '현재 상자별 송장 목록' })
  ).getAllByRole('listitem');

  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain('상자 1 · 출고 완료');
  expect(rows[0].textContent).toContain(
    '송장 TRACK-ONE · 한진택배 · 출고에 씀'
  );
  expect(rows[0].textContent).toContain('다른 주문과 함께 포장');
  expect(rows[1].textContent).toContain('송장번호 발급 전');
  expect(rows[2].textContent).toContain('현재 송장 없음');
  expect(section.textContent).not.toMatch(
    /OLD-TRACK|CANCELED-TRACK|VOID-TRACK|box-old/
  );
});

it('상자가 없어도 셀메이트로 보낸 송장을 표시한다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          boxes: [],
          uploadedWaybills: [
            {
              id: 'w1',
              trackingNo: 'SELLMATE-ONE',
              carrier: 'HANJIN',
              trackingUrl: 'https://tracking.example/1',
            },
            { trackingNo: 'SELLMATE-TWO', carrier: 'CJ', trackingUrl: null },
          ],
        },
      ],
    ],
    true
  );

  show();

  const rows = within(
    screen.getByRole('list', { name: '셀메이트 송장 목록' })
  ).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain('송장 SELLMATE-ONE · 한진택배');
  expect(
    within(rows[0])
      .getByRole('link', { name: /배송조회/ })
      .getAttribute('href')
  ).toBe('https://tracking.example/1');
  expect(within(rows[1]).queryByRole('link')).toBeNull();
  expect(screen.queryByText('현재 상자가 없습니다.')).toBeNull();
});

it('선택 주문 전환 중 이전 상자의 송장을 숨긴다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          boxes: [
            {
              shipmentId: 'box-a',
              status: 'shipped',
              otherOrders: false,
              waybill: {
                trackingNo: 'OLD-TRACK',
                carrier: 'HANJIN',
                status: 'used',
              },
            },
          ],
        },
      ],
    ],
    true
  );

  const view = show();
  expect(screen.getByText(/OLD-TRACK/)).toBeTruthy();

  setWorkView(
    [
      [
        'order-a',
        {
          boxes: [
            {
              shipmentId: 'box-a',
              status: 'shipped',
              otherOrders: false,
              waybill: {
                trackingNo: 'OLD-TRACK',
                carrier: 'HANJIN',
                status: 'used',
              },
            },
          ],
        },
      ],
    ],
    false
  );
  view.rerender(<OrderBoxWaybills orderId="order-b" />);

  expect(mockWorkView).toHaveBeenLastCalledWith(['order-b']);
  expect(screen.queryByText(/OLD-TRACK/)).toBeNull();
  expect(screen.getByRole('status').textContent).toContain(
    '상자 송장을 불러오는 중'
  );
});
