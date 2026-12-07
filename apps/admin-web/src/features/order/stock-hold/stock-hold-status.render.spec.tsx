/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StockHoldStatus } from './stock-hold-status';

const mockRead = jest.fn();
let mockPermissions: string[] = [];

jest.mock('@/features/main/read-gate', () => ({
  useReadGate: (permissions: string[]) => ({
    enabled: permissions.every((permission) =>
      mockPermissions.includes(permission)
    ),
    pending: false,
    failed: false,
    hiddenReason: null,
  }),
}));

jest.mock('@/lib/api/domains/orders/stock-hold-reasons.client', () => ({
  readStockHoldReasons: (...args: unknown[]) => mockRead(...args),
}));

beforeEach(() => {
  mockRead.mockReset();
  mockPermissions = [];
});

const hold = {
  excluded: { reason: '내부 사유', at: null },
  shipHold: {
    reason: '고객 요청',
    at: null,
    until: '2099-03-01T15:00:00.000Z',
  },
};

it('Core가 준 두 보류 상태만 표시하고 사유·해제 시각·쓰기 버튼은 숨긴다', () => {
  render(<StockHoldStatus hold={hold} />);

  expect(screen.getByText('배정 제외')).toBeTruthy();
  expect(screen.getByText('발송 보류')).toBeTruthy();
  expect(screen.queryByText('내부 사유')).toBeNull();
  expect(screen.queryByText('고객 요청')).toBeNull();
  expect(screen.queryByText(/2099/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('보류가 없으면 표시하지 않는다', () => {
  const { container } = render(
    <StockHoldStatus hold={{ excluded: null, shipHold: null }} />
  );

  expect(container.firstChild).toBeNull();
});

it('두 조회 권한이 모두 있을 때만 선택한 상자와 FO의 사유를 읽는다', async () => {
  mockPermissions = ['fulfillment.hold_reason.read'];
  const { rerender } = render(
    <StockHoldStatus
      hold={hold}
      shipmentId="shipment-1"
      fulfillmentOrderId="fo-1"
    />
  );

  expect(screen.queryByRole('button', { name: /사유 보기/ })).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();

  mockPermissions.push('fulfillment.order.read');
  mockRead.mockResolvedValue({
    shipmentId: 'shipment-1',
    fulfillmentOrderId: 'fo-1',
    items: [{ id: 'item-1', excludedReason: ' ', excludedAt: null }],
    order: { holdReason: null, holdUntil: null, holdSetAt: null },
  });
  rerender(
    <StockHoldStatus
      hold={hold}
      shipmentId="shipment-1"
      fulfillmentOrderId="fo-1"
    />
  );
  fireEvent.click(
    screen.getByRole('button', { name: '배정 제외 · 사유 보기' })
  );

  await waitFor(() =>
    expect(mockRead).toHaveBeenCalledWith(
      'shipment-1',
      'fo-1',
      expect.any(AbortSignal)
    )
  );
  expect(await screen.findByText(/항목 1: 기록된 사유가 없어요/)).toBeTruthy();
  expect(screen.getByText('기록된 사유가 없어요.')).toBeTruthy();
});

it('감사 기록 실패 시 사유를 표시하지 않는다', async () => {
  mockPermissions = ['fulfillment.hold_reason.read', 'fulfillment.order.read'];
  mockRead.mockRejectedValue({ statusCode: 503, message: 'unavailable' });
  render(
    <StockHoldStatus
      hold={hold}
      shipmentId="shipment-1"
      fulfillmentOrderId="fo-1"
    />
  );
  fireEvent.click(
    screen.getByRole('button', { name: '발송 보류 · 사유 보기' })
  );

  expect((await screen.findByRole('alert')).textContent).toBe(
    '감사 기록을 확인할 수 없어 사유를 표시하지 못했어요.'
  );
  expect(screen.queryByText('내부 사유')).toBeNull();
});

it.each([
  [403, '사유를 볼 권한이 없습니다.'],
  [404, '이 상자에서 선택한 출고주문을 확인할 수 없어요.'],
])('%s 응답은 민감한 사유 대신 안내를 표시한다', async (statusCode, message) => {
  mockPermissions = ['fulfillment.hold_reason.read', 'fulfillment.order.read'];
  mockRead.mockRejectedValue({ statusCode, message: 'server detail' });

  render(
    <StockHoldStatus
      hold={hold}
      shipmentId="shipment-1"
      fulfillmentOrderId="fo-1"
    />
  );
  fireEvent.click(screen.getByRole('button', { name: '발송 보류 · 사유 보기' }));

  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(screen.queryByText('내부 사유')).toBeNull();
});
