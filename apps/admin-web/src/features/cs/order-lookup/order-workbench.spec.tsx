/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { useReadGate } from '@/features/main/read-gate';
import { useFulfillmentShipments } from '@/lib/services/orders/queries';
import { OrderActionChoices } from './order-action-choices';
import { OrderStatusStrip } from './order-status-strip';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));
jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/features/main/read-gate', () => ({ useReadGate: jest.fn() }));
jest.mock('@/lib/services/orders/queries', () => ({
  useFulfillmentShipments: jest.fn(),
}));

const permissions = usePermissions as jest.Mock;
const readGate = useReadGate as jest.Mock;
const shipments = useFulfillmentShipments as jest.Mock;

beforeEach(() => {
  permissions.mockReset();
  readGate.mockReset();
  shipments.mockReset();
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['order.order.edit', 'order.order.cancel']),
  });
  readGate.mockReturnValue({ enabled: true, pending: false, failed: false });
  shipments.mockReturnValue({
    data: [{ status: 'draft' }],
    isError: false,
    isPending: false,
  });
});

it('주문을 고를 때 작업 미리보기를 보내지 않고, 닫힌 주문 취소를 회색으로 막는다', () => {
  render(
    <OrderActionChoices
      status="cancelled"
      hasLines
      returnHref="/cs/return-exchange"
    />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/이미 닫힌 주문입니다/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '반품·교환 진행 내역' })
  ).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: '먼저 보내기·순위 바꾸기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen
      .getByRole('button', { name: '잠깐 멈추기·배정에서 빼기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByRole('link', { name: '반품·교환 확인하기' })).toBeTruthy();
});

it('권한이 없으면 취소를 회색으로 두고 필요 권한과 갈 곳을 보인다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['order.order.edit']),
  });
  render(<OrderActionChoices status="confirmed" hasLines />);

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/필요한 권한: 주문 취소/)).toBeTruthy();
});

it('상자 조회 실패와 확인 불가 값을 구분하고 다시 불러오기를 제공한다', () => {
  const refresh = jest.fn();
  shipments.mockReturnValue({
    data: undefined,
    isError: true,
    isPending: false,
  });
  render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={Date.parse('2026-12-14T00:00:00Z')}
      stale
      refreshing={false}
      onRefresh={refresh}
    />
  );

  expect(screen.getByText(/최근 조회 실패/)).toBeTruthy();
  expect(screen.getByText(/조회 실패 · 아래 출고에서 다시 시도/)).toBeTruthy();
  expect(screen.getByText(/확인 불가 · 결제 화면에서 확인/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('Medusa 결제 조회 실패를 다른 채널의 확인 불가와 구분한다', () => {
  render(
    <OrderStatusStrip
      order={
        { id: 'test', status: 'confirmed', fulfillmentOrder: null } as never
      }
      paymentPending={false}
      paymentFailed
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );

  expect(screen.getByText('조회 실패 · 결제 화면에서 다시 확인')).toBeTruthy();
});

it('취소되거나 대체된 상자는 현재 상자 수에서 제외한다', () => {
  shipments.mockReturnValue({
    data: [
      { status: 'canceled' },
      { status: 'superseded' },
      { status: 'draft' },
    ],
    isError: false,
    isPending: false,
  });

  render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );

  expect(screen.getByText('1개 · 출고 상세에서 상태 확인')).toBeTruthy();
});
