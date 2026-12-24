/** @jest-environment jsdom */
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { rememberPending } from '@/features/order/fulfillments/detail/shipment-action-pending';
import { OrderFulfillmentSection } from './order-fulfillment-section';
import {
  CsFulfillmentWorkPanel,
  type FulfillmentWorkRequest,
} from './cs-fulfillment-work-panel';

const mockShipments = jest.fn();
const mockDetail = jest.fn();
const mockOutcome = jest.fn();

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
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => () => null,
}));
jest.mock('@/features/main/read-gate', () => ({
  useReadGate: () => ({ enabled: true, pending: false, failed: false }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissions: () => ({
    status: 'ready',
    permissions: new Set([
      'fulfillment.order.read',
      'fulfillment.shipment.read',
      'fulfillment.warehouse.operate',
    ]),
  }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/lib/services/orders', () => ({
  canRecallShipment: () => false,
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
  useFulfillmentRequestOutcome: () => mockOutcome(),
}));
jest.mock('@/lib/services/orders/queries', () => ({
  useFulfillmentShipments: (...args: unknown[]) => mockShipments(...args),
  useShipmentDetail: (...args: unknown[]) => mockDetail(...args),
  useConsolidationProgress: () => ({
    data: null,
    isSuccess: true,
    isError: false,
  }),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useChangeAllocationTier: jest.fn(),
  useShipHold: Object.assign(jest.fn(), {
    permission: ['fulfillment.order.hold'],
  }),
}));
jest.mock('@/features/order/fulfillments/detail/shipment-actions', () => ({
  ShipmentActions: ({
    onPendingKeyChange,
    requestedAction,
  }: {
    onPendingKeyChange?: (key: string | null) => void;
    requestedAction?: { replacingPendingKey?: string };
  }) => (
    <div role="dialog">
      분할 작업 패널
      {requestedAction?.replacingPendingKey}
      <button
        type="button"
        onClick={() => {
          jest
            .requireActual<
              typeof import('@/features/order/fulfillments/detail/shipment-action-pending')
            >('@/features/order/fulfillments/detail/shipment-action-pending')
            .rememberPending({
              shipmentId: 'ship-1',
              action: 'split',
              idempotencyKey: 'new-key',
              sentAt: Date.now(),
            });
          onPendingKeyChange?.('new-key');
        }}
      >
        새 요청 보내기
      </button>
    </div>
  ),
}));
jest.mock('@/features/order/fulfillments/detail/waybill-actions', () => ({
  WaybillActions: () => null,
}));
jest.mock('@/features/order/one-order-direct/direct-delivery-dialog', () => ({
  DirectDeliveryDialog: () => null,
}));
jest.mock('./cs-ship-hold-dialog', () => ({ CsShipHoldDialog: () => null }));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

function Together() {
  const [request, setRequest] = useState<FulfillmentWorkRequest | null>(null);
  const [activePendingKey, setActivePendingKey] = useState<string | null>(null);

  return (
    <>
      <OrderFulfillmentSection
        orderId="so-1"
        orderNo="AY-1"
        fulfillmentOrder={{ id: 'fo-1', status: 'draft' }}
        activeFulfillmentPendingKey={activePendingKey}
        onSelectFulfillment={(
          action,
          shipmentId,
          _opener,
          replacingPendingKey
        ) =>
          setRequest({ action, shipmentId, requestId: 1, replacingPendingKey })
        }
      />
      {request && (
        <CsFulfillmentWorkPanel
          foId="fo-1"
          orderNo="AY-1"
          request={request}
          onPendingKeyChange={setActivePendingKey}
        />
      )}
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  mockOutcome.mockReturnValue({
    data: null,
    isError: false,
    refetch: jest.fn(),
  });
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  mockDetail.mockReturnValue({
    data: {
      id: 'ship-1',
      status: 'draft',
      supplierId: null,
      lines: [{ fulfillmentOrderId: 'fo-1', qty: 2 }],
      waybills: [],
      dispatchAttempts: [],
    },
    isPending: false,
    isError: false,
  });
});

it('CS 목록에서 다시 하기를 고르면 옛 요청 키를 패널까지 전달한다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'split',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: false, status: null, completedAt: null },
    isError: false,
    refetch: jest.fn(),
  });
  render(<Together />);

  await userEvent.click(
    within(screen.getByRole('status')).getByRole('button', {
      name: '다시 하기',
    })
  );

  expect(screen.getByRole('dialog').textContent).toContain('old-key');
});

it('같은 상자 분할 패널을 열어도 옛 안내는 남고 패널이 보내는 키만 목록에서 숨긴다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'split',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  render(<Together />);

  expect(screen.getAllByRole('status')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: '분할' }));

  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getAllByRole('status')).toHaveLength(1);
  await userEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', {
      name: '새 요청 보내기',
    })
  );

  expect(screen.getAllByRole('status')).toHaveLength(1);
});
