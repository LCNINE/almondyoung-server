/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { CsFulfillmentWorkPanel } from './cs-fulfillment-work-panel';

const mockDetail = jest.fn();
const mockProgress = jest.fn();
const mockPermissions = jest.fn();
const mockCanRecall = jest.fn();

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
  canRecallShipment: (...args: unknown[]) => mockCanRecall(...args),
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
    onCompleted,
    onConflict,
  }: {
    shipment: { id: string };
    requestedAction: { kind: string };
    onCompleted?: (action: string) => void;
    onConflict?: () => void;
  }) => (
    <div role="dialog">
      {shipment.id} {requestedAction.kind} 기존 상자 창
      <button type="button" onClick={() => onCompleted?.(requestedAction.kind)}>
        작업 완료
      </button>
      <button type="button" onClick={onConflict}>
        409 거절
      </button>
    </div>
  ),
}));
jest.mock('@/features/order/fulfillments/detail/waybill-actions', () => ({
  WaybillActions: ({
    onVoidCompleted,
    onVoidConflict,
  }: {
    onVoidCompleted?: () => void;
    onVoidConflict?: () => void;
  }) => (
    <div role="dialog">
      기존 송장 창
      <button type="button" onClick={() => onVoidCompleted?.()}>
        무효 완료
      </button>
      <button type="button" onClick={onVoidConflict}>
        무효 409 거절
      </button>
    </div>
  ),
}));
jest.mock('@/features/order/fulfillments/detail/consolidation-sheet', () => ({
  ConsolidationSheet: ({
    onOpenChange,
  }: {
    onOpenChange: (open: boolean) => void;
  }) => (
    <div role="dialog">
      기존 묶음 창
      <button type="button" onClick={() => onOpenChange(false)}>
        묶음 창 닫기
      </button>
    </div>
  ),
}));
jest.mock('@/features/order/one-order-direct/direct-delivery-dialog', () => ({
  DirectDeliveryDialog: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog">
      기존 직배송 창
      <button type="button" onClick={onClose}>
        직배송 창 닫기
      </button>
    </div>
  ),
}));

const box = {
  id: 'ship-1',
  status: 'draft',
  supplierId: null,
  waybills: [],
  dispatchAttempts: [],
  lines: [{ fulfillmentOrderId: 'fo-1', qty: 2 }],
};

beforeEach(() => {
  mockDetail.mockReset();
  mockProgress.mockReset();
  mockPermissions.mockReset();
  mockCanRecall.mockReset();
  mockCanRecall.mockReturnValue(false);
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

it('묶음과 재개방 권한이 모두 없으면 두 권한을 안내한다', () => {
  mockDetail.mockReturnValue({
    data: { ...box, status: 'planned' },
    isPending: false,
    isError: false,
  });
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['fulfillment.shipment.read']),
  });

  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'consolidate', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  expect(screen.getByText(/필요한 권한: 상자 묶음, 출고 재개방/)).toBeTruthy();
});

it('송장 무효 완료 뒤에는 같은 요청의 성공 안내를 남긴다', () => {
  mockDetail.mockReturnValue({
    data: {
      ...box,
      waybills: [{ id: 'waybill-1', status: 'registered' }],
    },
    isPending: false,
    isError: false,
  });
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.shipment.reopen',
    ]),
  });

  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'void', shipmentId: 'ship-1', requestId: 1 }}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '무효 완료' }));

  expect(screen.getByText(/송장을 무효로 했어요/)).toBeTruthy();
  expect(screen.queryByText(/송장 무효 작업을 할 수 없어요/)).toBeNull();
});

it('분할 완료 안내는 그 요청에만 남고 새 작업에는 이어지지 않는다', () => {
  const request = {
    action: 'split' as const,
    shipmentId: 'ship-1',
    requestId: 1,
  };
  const { rerender } = render(
    <CsFulfillmentWorkPanel foId="fo-1" orderNo="AY-1" request={request} />
  );

  fireEvent.click(screen.getByRole('button', { name: '작업 완료' }));
  expect(screen.getByText(/상자를 나눴어요/)).toBeTruthy();

  rerender(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ ...request, requestId: 2 }}
    />
  );

  expect(screen.queryByText(/상자를 나눴어요/)).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
});

it('분할 완료와 409 거절 뒤 주문 작업 판정을 다시 읽는다', () => {
  const refresh = jest.fn();
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'split', shipmentId: 'ship-1', requestId: 1 }}
      onReadinessChanged={refresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '409 거절' }));
  expect(refresh).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '작업 완료' }));
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('송장 무효 완료와 409 거절 뒤 수령인 판정을 다시 읽는다', () => {
  mockDetail.mockReturnValue({
    data: { ...box, waybills: [{ id: 'waybill-1', status: 'registered' }] },
    isPending: false,
    isError: false,
  });
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.shipment.reopen',
    ]),
  });
  const refresh = jest.fn();
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'void', shipmentId: 'ship-1', requestId: 1 }}
      onReadinessChanged={refresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '무효 409 거절' }));
  expect(refresh).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '무효 완료' }));
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('직배송 창을 닫으면 주문 작업 판정을 한 번 다시 읽는다', () => {
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.order.write',
    ]),
  });
  const refresh = jest.fn();
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{
        action: 'direct_delivery',
        shipmentId: 'ship-1',
        requestId: 1,
      }}
      onReadinessChanged={refresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '직배송 창 닫기' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('출고 되돌리기 완료와 409 거절 뒤 주문 작업 판정을 다시 읽는다', () => {
  mockCanRecall.mockReturnValue(true);
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.dispatch.recall',
    ]),
  });
  const refresh = jest.fn();
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'recall', shipmentId: 'ship-1', requestId: 1 }}
      onReadinessChanged={refresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '409 거절' }));
  expect(refresh).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '작업 완료' }));
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('묶음 창을 닫으면 주문 작업 판정을 한 번 다시 읽는다', () => {
  mockPermissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'fulfillment.shipment.read',
      'fulfillment.shipment.consolidate',
    ]),
  });
  const refresh = jest.fn();
  render(
    <CsFulfillmentWorkPanel
      foId="fo-1"
      orderNo="AY-1"
      request={{ action: 'consolidate', shipmentId: 'ship-1', requestId: 1 }}
      onReadinessChanged={refresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '묶음 창 닫기' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});
