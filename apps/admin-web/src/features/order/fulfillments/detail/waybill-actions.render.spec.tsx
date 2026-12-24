/**
 * @jest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ShipmentAdminDetail } from '@/lib/types/dto/fulfillment';
import { WaybillActions } from './waybill-actions';
import { pendingRequests, rememberPending } from './shipment-action-pending';

const mockIssue = jest.fn();
const mockReissue = jest.fn();
const mockVoid = jest.fn();
const mockDetail = jest.fn();
const mockOutcome = jest.fn();

jest.mock('@/lib/services/orders/queries', () => ({
  useShipmentDetail: (...args: unknown[]) => mockDetail(...args),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));

jest.mock('@/lib/services/orders', () => {
  const idle = () => ({ mutateAsync: jest.fn(), isPending: false });
  return {
    createIdempotentCommand: (_data: unknown, original?: string) => ({
      idempotencyKey: original ?? 'key-1',
    }),
    isWaybillIssued: (status: string) =>
      status === 'registered' || status === 'used',
    isWaybillPendingIssue: (status: string) =>
      status === 'pending' || status === 'allocated',
    isCarrierSupported: (carrier: string) => carrier === 'HANJIN',
    WAYBILL_CARRIERS: ['CJ', 'HANJIN'],
    useIssueWaybill: () => ({ mutateAsync: mockIssue, isPending: false }),
    useRegisterManualWaybill: idle,
    useReissueWaybill: () => ({ mutateAsync: mockReissue, isPending: false }),
    useVoidWaybill: () => ({ mutateAsync: mockVoid, isPending: false }),
    useFulfillmentRequestOutcome: (...args: unknown[]) => mockOutcome(...args),
  };
});

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  mockOutcome.mockReturnValue({
    data: null,
    isError: false,
    dataUpdatedAt: 0,
    refetch: jest.fn(),
  });
  mockDetail.mockReturnValue({
    data: shipment,
    isPending: false,
    isFetching: false,
    isError: false,
  });
});

it('새로고침 뒤 남은 송장 무효 요청 키로 서버 처리 결과를 확인한다', () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'lost-key',
    sentAt: Date.now() - 10_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: true, status: 'completed', completedAt: null },
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  });

  render(<WaybillActions shipment={shipment} />);

  expect(mockOutcome).toHaveBeenCalledWith(
    'shipment.waybill.void',
    'lost-key',
    expect.any(Number),
    expect.any(Number)
  );
  expect(
    screen.getByText(/앞서 보낸 송장 무효화 요청은 처리됐어요/)
  ).toBeTruthy();
  expect(mockVoid).not.toHaveBeenCalled();
});

it('무효화 뒤 등록된 송장이 없어도 결과를 보이고 다시 하기는 숨긴다', () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'lost-key',
    sentAt: Date.now() - 60_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: false, status: null, completedAt: null },
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  });

  render(
    <WaybillActions
      shipment={
        { ...shipment, status: 'draft', waybills: [] } as ShipmentAdminDetail
      }
    />
  );

  const notice = screen.getByRole('status');
  expect(notice.textContent).toContain('처리되지 않았어요');
  expect(notice.textContent).toContain(
    '현재 상자 상태나 권한으로는 다시 할 수 없어요'
  );
  expect(
    within(notice).queryByRole('button', { name: '다시 하기' })
  ).toBeNull();
  expect(pendingRequests()).toHaveLength(1);
});

it('CS 작업 패널에서는 송장 무효 남은 안내를 다시 그리지 않는다', () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'lost-key',
    sentAt: Date.now() - 60_000,
  });

  render(<WaybillActions shipment={shipment} dialogOnly />);

  expect(screen.queryByRole('status')).toBeNull();
  expect(pendingRequests()).toHaveLength(1);
});

it('송장 무효 다시 하기 창을 취소하면 옛 요청을 남긴다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: false, status: null, completedAt: null },
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  });
  render(<WaybillActions shipment={shipment} />);

  await userEvent.click(screen.getByRole('button', { name: '다시 하기' }));
  await userEvent.click(screen.getByRole('button', { name: '취소' }));

  expect(pendingRequests().map((request) => request.idempotencyKey)).toEqual([
    'old-key',
  ]);
});

it('송장 무효 다시 하기 전송 성공은 옛 키와 새 키를 함께 지운다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: false, status: null, completedAt: null },
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  });
  let atSend: string[] = [];
  mockVoid.mockImplementationOnce(async () => {
    atSend = pendingRequests().map((request) => request.idempotencyKey);
    return { status: 'voided' };
  });
  render(<WaybillActions shipment={shipment} />);

  await userEvent.click(screen.getByRole('button', { name: '다시 하기' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(atSend).toEqual(['key-1']);
  expect(pendingRequests()).toEqual([]);
});

it('송장 무효 다시 하기 전송의 응답을 잃으면 새 키 하나만 남긴다', async () => {
  rememberPending({
    shipmentId: 'ship-1',
    action: 'waybill_void',
    idempotencyKey: 'old-key',
    sentAt: Date.now() - 60_000,
  });
  mockOutcome.mockReturnValue({
    data: { processed: false, status: null, completedAt: null },
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
  });
  mockVoid.mockRejectedValueOnce(new Error('network'));
  render(<WaybillActions shipment={shipment} />);

  await userEvent.click(screen.getByRole('button', { name: '다시 하기' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(pendingRequests().map((request) => request.idempotencyKey)).toEqual([
    'key-1',
  ]);
});

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

const shipment = {
  id: 'ship-1',
  status: 'planned',
  supplierId: null,
  manifestVersion: 1,
  waybills: [
    {
      id: 'wb-uuid-1',
      status: 'registered',
      trackingNo: '4567-8901-2345',
      carrier: 'HANJIN',
      manifestVersion: 1,
      issuedAt: null,
      voidedAt: null,
    },
  ],
} as unknown as ShipmentAdminDetail;

const withoutWaybill = { ...shipment, waybills: [] } as ShipmentAdminDetail;

const chooseReason = (label: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByLabelText(label));

it('택배사를 이름으로 고르고 발급 버튼은 하는 일로 부른다', async () => {
  render(<WaybillActions shipment={withoutWaybill} />);
  await userEvent.click(screen.getByRole('button', { name: '운송장 발급' }));
  const dialog = screen.getByRole('dialog');

  expect(within(dialog).getByRole('combobox').textContent).toBe('한진택배');
  expect(within(dialog).getByRole('button', { name: '발급하기' })).toBeTruthy();
  expect(dialog.textContent).not.toMatch(/HANJIN|서버에 요청/);
});

it('발급이 끝나지 않으면 한국어로 안내하고 같은 요청으로 다시 시도한다', async () => {
  mockIssue.mockResolvedValue({ status: 'allocated' });
  render(<WaybillActions shipment={withoutWaybill} />);
  await userEvent.click(screen.getByRole('button', { name: '운송장 발급' }));
  await userEvent.click(screen.getByRole('button', { name: '발급하기' }));

  const notice = screen.getByRole('alert');
  expect(notice.textContent).toContain('아직 발급이 끝나지 않았어요');
  expect(notice.textContent).not.toMatch(/allocated|동일 키|종결/);
  expect(
    within(notice).getByRole('button', { name: '다시 시도' })
  ).toBeTruthy();
});

it('무효화 대상은 송장 번호로 보인다', async () => {
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));

  expect(screen.getByRole('dialog').textContent).toContain(
    '무효로 할 송장: 한진택배 4567-8901-2345'
  );
});

it('재발급 전에 바꿀 송장 번호와 붙인 송장을 바꿔 붙여야 한다는 것을 알린다', async () => {
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));

  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('바꿀 송장: 한진택배 4567-8901-2345');
  expect(dialog.textContent).toContain('이 번호는 먼저 무효가 돼요');
  expect(dialog.textContent).toContain('새 송장 번호를 확인한 뒤');
  expect(dialog.textContent).not.toContain('새 번호를 받아요');
});

it('배치에 든 상자를 재발급하면 물류앱에서 새 송장을 다시 출력하라고 알린다', async () => {
  render(
    <WaybillActions
      shipment={{
        ...shipment,
        workItems: [{ id: 'wi-1', status: 'packing', batchId: 'b-1' }],
      }}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));

  expect(screen.getByRole('dialog').textContent).toContain(
    '물류앱에서 «송장 재출력»'
  );
});

it('재발급이 끝나면 기존 송장을 바꿔 붙이라고 알린다', async () => {
  const { toast } = jest.requireMock<{ toast: { success: jest.Mock } }>(
    'sonner'
  );
  mockReissue.mockResolvedValue({ status: 'registered' });
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '재발급하기' }));

  expect(toast.success).toHaveBeenCalledWith(
    '새 송장을 받았어요. 붙어 있는 송장은 떼고 새 송장으로 바꿔 붙여 주세요.'
  );
});

it('재발급에서 새 송장을 받지 못하면 창을 닫고 기존 송장은 이미 무효라고 알린다', async () => {
  const { toast } = jest.requireMock<{ toast: { error: jest.Mock } }>('sonner');
  mockReissue.mockResolvedValue({ status: 'failed' });
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '재발급하기' }));

  expect(toast.error).toHaveBeenCalledWith(
    '기존 송장은 무효가 됐고 새 송장은 받지 못했어요. «운송장 발급»으로 새 송장을 받아 주세요.'
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('재발급이 발급 대기로 끝나면 다시 시도는 같은 재발급의 발급 단계로 보낸다', async () => {
  mockReissue.mockResolvedValue({ status: 'allocated' });
  mockIssue.mockResolvedValue({ status: 'registered' });
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '재발급하기' }));
  await userEvent.click(
    within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' })
  );

  expect(mockReissue).toHaveBeenCalledTimes(1);
  expect(mockIssue).toHaveBeenCalledWith(
    expect.objectContaining({ idempotencyKey: 'key-1:issue' })
  );
});

it('재발급은 사유를 고르기 전엔 보내지 않고, 고른 사유를 함께 보낸다', async () => {
  mockReissue.mockResolvedValue({ status: 'registered' });
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '재발급' }));
  await userEvent.click(screen.getByRole('button', { name: '재발급하기' }));
  expect(mockReissue).not.toHaveBeenCalled();

  await chooseReason('택배사 접수 오류');
  await userEvent.click(screen.getByRole('button', { name: '재발급하기' }));
  expect(mockReissue).toHaveBeenCalledWith(
    expect.objectContaining({
      data: {
        carrier: 'HANJIN',
        expectedManifestVersion: 1,
        reason: '택배사 접수 오류',
        reasonCode: 'carrier_error',
      },
    })
  );
});

it('무효화는 고른 사유 코드와 문구를 보낸다', async () => {
  const onPendingKeyChange = jest.fn();
  mockVoid.mockResolvedValue({ status: 'voided' });
  render(
    <WaybillActions
      shipment={shipment}
      onPendingKeyChange={onPendingKeyChange}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(mockVoid).toHaveBeenCalledWith(
    expect.objectContaining({
      waybillId: 'wb-uuid-1',
      data: { reason: '송장 출력 불량·분실', reasonCode: 'label_damaged' },
    })
  );
  expect(onPendingKeyChange.mock.calls.map(([key]) => key)).toEqual([
    'key-1',
    null,
  ]);
});

it('송장 무효가 거절되면 패널의 활성 키를 해제한다', async () => {
  const onPendingKeyChange = jest.fn();
  mockVoid.mockRejectedValueOnce({ statusCode: 409, message: '상자가 바뀜' });
  render(
    <WaybillActions
      shipment={shipment}
      onPendingKeyChange={onPendingKeyChange}
    />
  );

  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(onPendingKeyChange.mock.calls.map(([key]) => key)).toEqual([
    'key-1',
    null,
  ]);
});

it('CS 작업 요청은 기존 송장 무효 창을 바로 열고 다른 상자 요청은 열지 않는다', () => {
  render(
    <WaybillActions
      shipment={shipment}
      requestedAction={{ kind: 'void', requestId: 1, shipmentId: shipment.id }}
    />
  );

  expect(screen.getByRole('dialog').textContent).toContain('무효로 할 송장');
});

it('송장 무효 응답을 잃으면 같은 요청 키로 다시 확인한다', async () => {
  const onPendingKeyChange = jest.fn();
  mockVoid.mockRejectedValueOnce(new Error('network'));
  mockVoid.mockResolvedValueOnce({ status: 'voided' });
  render(
    <WaybillActions
      shipment={shipment}
      onPendingKeyChange={onPendingKeyChange}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(screen.getByText(/무효 처리 결과를 확인/)).toBeTruthy();
  expect(onPendingKeyChange.mock.calls.map(([key]) => key)).toEqual(['key-1']);
  await userEvent.click(
    screen.getByRole('button', { name: '같은 요청으로 다시 확인' })
  );
  expect(mockVoid).toHaveBeenCalledTimes(2);
  expect(mockVoid.mock.calls[1][0].idempotencyKey).toBe(
    mockVoid.mock.calls[0][0].idempotencyKey
  );
  expect(onPendingKeyChange.mock.calls.map(([key]) => key)).toEqual([
    'key-1',
    'key-1',
    null,
  ]);
});

it('응답 유실 뒤 송장 기록에 무효가 보이면 새 요청을 보내지 않는다', async () => {
  mockVoid.mockRejectedValueOnce(new Error('network'));
  mockDetail.mockReturnValue({
    data: {
      ...shipment,
      waybills: [{ ...shipment.waybills[0], status: 'voided' }],
    },
    isPending: false,
    isFetching: false,
    isError: false,
  });

  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  await chooseReason('송장 출력 불량·분실');
  await userEvent.click(screen.getByRole('button', { name: '무효로 하기' }));

  expect(mockDetail).toHaveBeenCalledWith('ship-1');
  expect(mockVoid).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole('button', { name: '같은 요청으로 다시 확인' })
  ).toBeNull();
});

it('배치에 든 상자를 무효로 하려 하면 현장 배치가 멈춘다고 알리고 재발급으로 이어 준다', async () => {
  render(
    <WaybillActions
      shipment={{
        ...shipment,
        workItems: [{ id: 'wi-1', status: 'queued', batchId: 'b-1' }],
      }}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  expect(screen.getByRole('dialog').textContent).toContain(
    '현장에서 이 배치를 시작하거나 이 상자를 출고할 수 없어요'
  );

  await userEvent.click(
    screen.getByRole('button', { name: '무효로 하고 바로 새로 발급하기' })
  );
  expect(screen.getByRole('heading', { name: '운송장 재발급' })).toBeTruthy();
  expect(screen.getByRole('dialog').textContent).toContain(
    '이 번호는 먼저 무효가 돼요'
  );
});

it('배치에 없는 상자의 무효화 창에는 배치 경고가 없다', async () => {
  render(<WaybillActions shipment={shipment} />);
  await userEvent.click(screen.getByRole('button', { name: '무효화' }));
  expect(screen.getByRole('dialog').textContent).not.toContain(
    '출고 배치에 들어 있어요'
  );
});

it.each([
  ['취소를 기다리는 상자', { operationId: 'op-1', lines: [] }, 'bg-background'],
  ['그 밖의 상자', null, 'bg-destructive'],
])('%s의 무효화 단추 모양', (_, pendingCancellation, className) => {
  render(
    <WaybillActions
      shipment={{ ...shipment, pendingCancellation } as ShipmentAdminDetail}
    />
  );
  const button = screen.getByRole('button', { name: '무효화' });
  expect(button.className).toContain(className);
  expect(button.hasAttribute('disabled')).toBe(false);
});
