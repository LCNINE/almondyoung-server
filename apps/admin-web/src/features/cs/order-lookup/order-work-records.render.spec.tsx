/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { OrderWorkRecords } from './order-work-records';

jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));

const mockWorkView = jest.mocked(useOrderWorkView);

function setWorkView(
  orders: Array<[string, { csRecords: Array<Record<string, unknown>> }]>,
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

it('기존 주문 처리 기록에서 자유 글과 송장 번호는 보이지 않는다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'INTERNAL_RECORD_KEY',
              type: 'waybill_change',
              done: false,
              at: '2026-12-10T01:00:00.000Z',
              actorId: 'INTERNAL_ACTOR_ID',
              note: 'HIDDEN_NOTE',
              payload: 'HIDDEN_PAYLOAD',
            },
          ],
        },
      ],
    ],
    true
  );

  render(<OrderWorkRecords orderId="order-a" />);

  const list = screen.getByRole('list', { name: '주문 처리 기록 목록' });
  expect(list.tabIndex).toBe(0);
  expect(list.textContent).toContain('송장변경');
  expect(list.textContent).toContain('미처리');
  expect(list.querySelector('time')?.getAttribute('dateTime')).toBe(
    '2026-12-10T01:00:00.000Z'
  );
  expect(document.body.textContent).not.toMatch(
    /INTERNAL_RECORD_KEY|INTERNAL_ACTOR_ID|HIDDEN_NOTE|HIDDEN_PAYLOAD/
  );
});

it('더 보내기 기록의 정해진 사유와 수량만 보인다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'extra-send:amendment-a:line-a',
              type: 'order_edit',
              done: true,
              at: '2026-12-10T01:00:00.000Z',
              note: '누락 재발송 1개',
            },
            {
              key: 'amendment:old:order_edit:line-a',
              type: 'order_edit',
              done: true,
              at: '2026-12-11T01:00:00.000Z',
              note: 'HIDDEN_FREE_TEXT',
            },
          ],
        },
      ],
    ],
    true
  );

  render(<OrderWorkRecords orderId="order-a" />);

  expect(screen.getByText('누락 재발송 1개')).toBeTruthy();
  expect(document.body.textContent).not.toContain('HIDDEN_FREE_TEXT');
});

it('주문을 바꾸는 동안 이전 주문의 기록을 보이지 않는다', () => {
  setWorkView(
    [
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'old',
              type: 'consult',
              done: true,
              at: '2026-12-10T01:00:00.000Z',
            },
          ],
        },
      ],
    ],
    true
  );
  const view = render(<OrderWorkRecords orderId="order-a" />);
  expect(
    screen.getByRole('list', { name: '주문 처리 기록 목록' })
  ).toBeTruthy();

  setWorkView(
    [
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'old',
              type: 'consult',
              done: true,
              at: '2026-12-10T01:00:00.000Z',
            },
          ],
        },
      ],
    ],
    false
  );
  view.rerender(<OrderWorkRecords orderId="order-b" />);

  expect(mockWorkView).toHaveBeenLastCalledWith(['order-b']);
  expect(
    screen.queryByRole('list', { name: '주문 처리 기록 목록' })
  ).toBeNull();
  expect(screen.getByText('처리 기록을 불러오는 중…')).toBeTruthy();
  expect(screen.getByRole('status')).toBeTruthy();
});
