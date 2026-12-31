/** @jest-environment jsdom */
import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  pendingRequests,
  rememberPending,
} from '@/features/order/fulfillments/detail/shipment-action-pending';
import { OrderFulfillmentSection } from './order-fulfillment-section';
import {
  CsFulfillmentWorkPanel,
  type FulfillmentWorkRequest,
} from './cs-fulfillment-work-panel';

const mockShipments = jest.fn();
const mockDetail = jest.fn();
const mockOutcome = jest.fn();
const mockSplit = jest.fn();
let mockKeyNumber = 0;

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
  usePermissionCheck: () => ({ can: () => false, canRun: () => true }),
  useCanRun: () => ({ status: 'ready', allowed: true }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/lib/services/orders', () => ({
  canRecallShipment: () => false,
  createIdempotentCommand: () => ({
    idempotencyKey: `new-key-${++mockKeyNumber}`,
  }),
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
  isRecoverableOperation: () => true,
  parseServerError: jest.requireActual<typeof import('@/lib/api/server-error')>(
    '@/lib/api/server-error'
  ).parseServerError,
  useCreateShipmentConsolidation: () => ({ isPending: false }),
  useFulfillmentOperation: () => ({ data: null }),
  useFulfillmentRequestOutcome: () => mockOutcome(),
  usePlanShipment: () => ({ isPending: false }),
  useRecallShipment: () => ({ isPending: false }),
  useReviseShipmentRecipient: () => ({ isPending: false }),
  useSplitShipment: () => ({ mutateAsync: mockSplit, isPending: false }),
}));
jest.mock('@/lib/services/inventory/queries', () => ({
  useDeliveryProfiles: () => ({ data: [], isLoading: false, isError: false }),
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
jest.mock('@/features/order/fulfillments/detail/waybill-actions', () => ({
  WaybillActions: () => null,
}));
jest.mock('@/features/order/fulfillments/detail/consolidation-sheet', () => ({
  ConsolidationSheet: () => null,
}));
jest.mock('@/features/order/one-order-direct/direct-delivery-button', () => ({
  DirectDeliveryButton: () => null,
}));
jest.mock('@/features/order/one-order-direct/direct-delivery-dialog', () => ({
  DirectDeliveryDialog: () => null,
}));
jest.mock('./cs-ship-hold-dialog', () => ({ CsShipHoldDialog: () => null }));
jest.mock('./order-shortage-notice', () => ({
  OrderShortageNotice: () => null,
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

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
  mockKeyNumber = 0;
  mockSplit.mockReset();
  mockSplit.mockResolvedValue({
    operationId: 'op-1',
    operationStatus: 'completed',
  });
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
      warehouseId: 'wh-1',
      supplierId: null,
      manifestVersion: 7,
      reservationVersion: 2,
      recipientSnapshot: null,
      lines: [
        {
          id: 'line-1',
          fulfillmentOrderId: 'fo-1',
          fulfillmentOrderItemId: 'item-1',
          skuId: 'sku-1',
          qty: 2,
          reservedQty: 2,
          inspectedQty: 0,
          lineVersion: 3,
          origin: null,
          reservations: [],
        },
      ],
      waybills: [],
      workItems: [],
      dispatchAttempts: [],
      operations: [],
    },
    isPending: false,
    isError: false,
  });
});

async function chooseReason() {
  const dialog = screen.getByRole('dialog');
  await userEvent.click(
    within(dialog).getByRole('radio', {
      name: '고객이 일부 먼저 보내 달라고 요청',
    })
  );
  await userEvent.click(
    within(dialog).getByRole('radio', { name: '카카오 상담' })
  );
}

it('CS 목록에서 다시 하기 후 전송 성공하면 옛 안내를 없앤다', async () => {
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Together />
    </QueryClientProvider>
  );

  await userEvent.click(
    within(screen.getByRole('status')).getByRole('button', {
      name: '다시 하기',
    })
  );

  await chooseReason();
  await userEvent.click(screen.getByRole('button', { name: '분할하기' }));

  expect(mockSplit).toHaveBeenCalledTimes(1);
  expect(pendingRequests()).toEqual([]);
  expect(screen.queryByText(/앞서 보낸 상자 분할 요청/)).toBeNull();
});

it('같은 상자 분할 패널을 열어도 옛 안내는 남고 패널이 보내는 키만 목록에서 숨긴다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'split',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Together />
    </QueryClientProvider>
  );

  expect(screen.getAllByRole('status')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: '분할' }));

  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getAllByRole('status')).toHaveLength(1);
  let rejectRequest: (error: unknown) => void = () => {};
  mockSplit.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectRequest = reject;
    })
  );
  await chooseReason();
  const send = userEvent.click(
    screen.getByRole('button', { name: '분할하기' })
  );

  await waitFor(() =>
    expect(pendingRequests().map((request) => request.idempotencyKey)).toEqual([
      'old-key',
      'new-key-1',
    ])
  );
  expect(screen.getAllByRole('status')).toHaveLength(1);
  rejectRequest({ statusCode: 500, message: 'Network Error' });
  await send;

  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toContain('응답 대기');
});
