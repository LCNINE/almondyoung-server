/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { RecipientActionGate } from './recipient-action-gate';

jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('./recipient-preview', () => ({
  RecipientPreview: () => <p>수령인 정정 작업 열림</p>,
}));

const permissions = usePermissions as jest.Mock;
const orderId = '11111111-1111-4111-8111-111111111111';

beforeEach(() => permissions.mockReset());

it.each([
  [['order.order.edit'], '수령인 정보 정정'],
  [['fulfillment.shipment.override_recipient'], '주문 편집'],
])('두 권한 중 하나라도 없으면 작업을 잠근다', (held, missing) => {
  permissions.mockReturnValue({ status: 'ready', permissions: new Set(held) });

  render(<RecipientActionGate orderId={orderId} closed={false} />);

  expect(
    screen.getByText(
      `필요한 권한: ${missing}. 권한 있는 주문 담당자에게 넘기세요.`
    )
  ).toBeTruthy();
  expect(screen.queryByText('수령인 정정 작업 열림')).toBeNull();
});

it('두 권한이 모두 있으면 작업을 연다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'order.order.edit',
      'fulfillment.shipment.override_recipient',
    ]),
  });

  render(<RecipientActionGate orderId={orderId} closed={false} />);

  expect(screen.getByText('수령인 정정 작업 열림')).toBeTruthy();
});
