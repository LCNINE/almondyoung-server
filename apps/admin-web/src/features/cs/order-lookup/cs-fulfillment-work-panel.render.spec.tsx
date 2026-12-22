/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { CsFulfillmentWorkPanel } from './cs-fulfillment-work-panel';

const mockDetail = jest.fn();
const mockProgress = jest.fn();
const mockPermissions = jest.fn();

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
jest.mock('@/features/main/read-gate', () => ({
  useReadGate: () => ({ enabled: true, pending: false, failed: false }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissions: () => mockPermissions(),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/lib/services/orders', () => ({
  canRecallShipment: () => false,
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
}));
jest.mock('@/lib/services/orders/queries', () => ({
  useShipmentDetail: (...args: unknown[]) => mockDetail(...args),
  useConsolidationProgress: (...args: unknown[]) => mockProgress(...args),
}));
jest.mock('@/features/order/fulfillments/detail/shipment-actions', () => ({
  ShipmentActions: ({
    shipment,
    requestedAction,
  }: {
    shipment: { id: string };
    requestedAction: { kind: string };
  }) => (
    <div role="dialog">
      {shipment.id} {requestedAction.kind} 기존 상자 창
    </div>
  ),
}));
jest.mock('@/features/order/fulfillments/detail/waybill-actions', () => ({
  WaybillActions: () => <div role="dialog">기존 송장 창</div>,
}));
jest.mock('@/features/order/fulfillments/detail/consolidation-sheet', () => ({
  ConsolidationSheet: () => <div role="dialog">기존 묶음 창</div>,
}));
jest.mock('@/features/order/one-order-direct/direct-delivery-dialog', () => ({
  DirectDeliveryDialog: () => <div role="dialog">기존 직배송 창</div>,
}));

const box = {
  id: 'ship-1',
  status: 'draft',
  supplierId: null,
  waybills: [],
  dispatchAttempts: [],
  lines: [{ fulfillmentOrderId: 'fo-1' }],
};

beforeEach(() => {
  mockDetail.mockReset();
  mockProgress.mockReset();
  mockPermissions.mockReset();
  mockDetail.mockReturnValue({ data: box, isPending: false, isError: false });
  mockProgress.mockReturnValue({ data: null, isSuccess: true, isError: false });
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.warehouse.operate',
    ]),
  });
});

it('고른 주문 상자를 읽어 CS 작업 자리에서 기존 분할 창을 연다', () => {
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'split', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  expect(mockDetail).toHaveBeenCalledWith('ship-1');
  expect(screen.getByRole('dialog').textContent).toContain(
    'ship-1 split 기존 상자 창'
  );
  expect(
    screen.getByRole('link', { name: '상자 상세 보기' }).getAttribute('href')
  ).toContain('shipmentId=ship-1');
});

it('쓰기 권한 없는 CS에게 필요 권한과 넘길 상자 링크를 보인다', () => {
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['fulfillment.shipment.read']),
  });

  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'split', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText(/필요한 권한: 창고 출고 작업/)).toBeTruthy();
  expect(screen.getByRole('link', { name: '상자 상세 보기' })).toBeTruthy();
});

it('권한 조회가 끝나기 전에는 권한 없음으로 판단하지 않는다', () => {
  mockPermissions.mockReturnValue({
    status: 'loading',
    permissions: new Set(),
  });

  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'split', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  expect(screen.getByText('권한을 확인하는 중이에요.')).toBeTruthy();
  expect(screen.queryByText(/필요한 권한: 창고 출고 작업/)).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('다른 출고주문의 상자로 바뀌면 작업 창을 열지 않는다', () => {
  mockDetail.mockReturnValue({
    data: { ...box, lines: [{ fulfillmentOrderId: 'fo-2' }] },
    isPending: false,
    isError: false,
  });

  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'split', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(
    '이 주문의 상자를 찾지 못했어요'
  );
});
