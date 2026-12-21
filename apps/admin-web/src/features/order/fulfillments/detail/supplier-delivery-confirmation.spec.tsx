/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { orderQueryKeys } from '@/lib/services/orders/query-keys';
import type { ShipmentAdminDetail } from '@/lib/types/dto/fulfillment';
import { SupplierDeliveryConfirmation } from './supplier-delivery-confirmation';

const mockConfirm = jest.fn();
const mockGetRecord = jest.fn();
let mockReason: string | null = null;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ blockedReason: () => mockReason }),
}));
jest.mock('@/components/auth/blocked-reason', () => ({
  BlockedReason: ({
    reason,
    children,
  }: {
    reason: string | null;
    children: (props: { 'aria-disabled'?: true }) => ReactNode;
  }) => children(reason ? { 'aria-disabled': true } : {}),
}));
jest.mock('./operation-operator', () => ({
  useOperatorNames: () => () => '',
}));
jest.mock('@/lib/api/domains/orders/supplier-delivery.client', () => ({
  supplierDeliveryClient: {
    confirm: (...args: unknown[]) => mockConfirm(...args),
    getRecord: (...args: unknown[]) => mockGetRecord(...args),
  },
}));

const shipment = {
  id: 'shipment-1',
  supplierId: 'supplier-1',
  status: 'shipped',
  dispatchAttempts: [
    {
      id: 'attempt-1',
      attemptNo: 1,
      status: 'dispatched',
      waybillId: 'waybill-1',
    },
  ],
  waybills: [{ id: 'waybill-1', status: 'used', trackingNo: 'TEST-1' }],
} as unknown as ShipmentAdminDetail;

let nextKey = 0;
Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: () => `key-${++nextKey}`,
});

afterEach(() => {
  cleanup();
  mockConfirm.mockReset();
  mockGetRecord.mockReset();
  mockReason = null;
  nextKey = 0;
});

function renderConfirmation(currentShipment = shipment) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

  render(
    <QueryClientProvider client={queryClient}>
      <SupplierDeliveryConfirmation shipment={currentShipment} />
    </QueryClientProvider>
  );

  return invalidate;
}

it('배송완료 기록을 재조회해 시각·확인자 끝자리·근거를 보인다', async () => {
  mockGetRecord.mockResolvedValue({
    confirmed: true,
    actorId: '12345678-1234-1234-1234-abcdef123456',
    confirmedAt: '2026-12-21T03:00:00.000Z',
    evidenceSource: 'manual',
    evidence: '[가림]',
  });
  renderConfirmation({ ...shipment, status: 'delivered' });

  expect(await screen.findByText(/확인자 ID 끝자리 ef123456/)).toBeTruthy();
  expect(screen.getByText(/확인 근거: \[가림\]/)).toBeTruthy();
  expect(screen.getByText(/배송 확인 시각:/)).toBeTruthy();
  expect(screen.queryByText(/12345678-1234-1234-1234-abcdef123456/)).toBeNull();
  expect(mockGetRecord).toHaveBeenCalledWith(shipment.id);
  expect(screen.getByText(/배송 확인 뒤에는 출고를 되돌리거나/)).toBeTruthy();
  expect(
    screen.getByText(/공급처가 준 실제 송장번호를 CS 담당자에게/)
  ).toBeTruthy();
});

it('기록 조회에 실패해도 송장 오기 인계 방법을 보인다', async () => {
  mockGetRecord.mockRejectedValue(new Error('read failed'));
  renderConfirmation({ ...shipment, status: 'delivered' });

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(
    screen.getByText(/공급처가 준 실제 송장번호를 CS 담당자에게/)
  ).toBeTruthy();
});

it('아직 배송 확인 전인 상자에는 확인 뒤 송장 안내를 보이지 않는다', () => {
  renderConfirmation();

  expect(screen.queryByText(/배송 확인 뒤에는 출고를 되돌리거나/)).toBeNull();
});

it('배송 확인 권한이 없으면 이유를 보이고 입력과 실행을 막는다', async () => {
  mockReason = '이 작업에는 공급처 배송 확인 권한이 필요합니다.';
  renderConfirmation();
  const user = userEvent.setup();

  expect(screen.getAllByText(mockReason).length).toBeGreaterThan(0);
  expect(
    screen.getByRole('textbox', { name: '배송 확인 근거' })
  ).toHaveProperty('disabled', true);
  await user.click(screen.getByRole('button', { name: '배송 확인' }));
  expect(mockConfirm).not.toHaveBeenCalled();
});

it('409 응답은 서버 문구를 보이고 상자를 다시 읽으며 다음 요청에 새 키를 쓴다', async () => {
  mockConfirm.mockRejectedValue({
    statusCode: 409,
    response: { message: '발송된 공급처 상자만 배송 확인할 수 있습니다.' },
  });
  const invalidate = renderConfirmation();
  const user = userEvent.setup();

  await user.type(
    screen.getByRole('textbox', { name: '배송 확인 근거' }),
    '배송 완료 확인'
  );
  await user.click(screen.getByRole('button', { name: '배송 확인' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '발송된 공급처 상자만 배송 확인할 수 있습니다.'
  );
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderQueryKeys.shipment(shipment.id),
    })
  );
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: orderQueryKeys.fulfillments,
  });

  await user.click(screen.getByRole('button', { name: '배송 확인' }));
  await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(2));
  expect(mockConfirm.mock.calls[1][2]).not.toBe(mockConfirm.mock.calls[0][2]);
});

it('응답이 없으면 결과 불명 안내와 같은 키 재전송을 유지한다', async () => {
  mockConfirm.mockRejectedValue(new Error('Network Error'));
  const invalidate = renderConfirmation();
  const user = userEvent.setup();

  await user.type(
    screen.getByRole('textbox', { name: '배송 확인 근거' }),
    '배송 완료 확인'
  );
  await user.click(screen.getByRole('button', { name: '배송 확인' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '처리 결과를 확인하지 못했습니다. 같은 근거로 다시 시도해 주세요.'
  );
  expect(invalidate).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: '배송 확인' }));
  await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(2));
  expect(mockConfirm.mock.calls[1][2]).toBe(mockConfirm.mock.calls[0][2]);
});

it('403 응답은 권한 회수를 알리고 상자를 다시 읽는다', async () => {
  mockConfirm.mockRejectedValue({
    statusCode: 403,
    response: { message: '권한이 없습니다.' },
  });
  const invalidate = renderConfirmation();
  const user = userEvent.setup();

  await user.type(
    screen.getByRole('textbox', { name: '배송 확인 근거' }),
    '배송 완료 확인'
  );
  await user.click(screen.getByRole('button', { name: '배송 확인' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '이 작업을 할 권한이 없어졌어요.'
  );
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderQueryKeys.shipment(shipment.id),
    })
  );
});

it('5xx 응답은 결과 불명 안내와 같은 키 재전송을 유지한다', async () => {
  mockConfirm.mockRejectedValue({
    statusCode: 503,
    response: { message: '일시적인 오류입니다.' },
  });
  const invalidate = renderConfirmation();
  const user = userEvent.setup();

  await user.type(
    screen.getByRole('textbox', { name: '배송 확인 근거' }),
    '배송 완료 확인'
  );
  await user.click(screen.getByRole('button', { name: '배송 확인' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '처리 결과를 확인하지 못했습니다. 같은 근거로 다시 시도해 주세요.'
  );
  expect(invalidate).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: '배송 확인' }));
  await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(2));
  expect(mockConfirm.mock.calls[1][2]).toBe(mockConfirm.mock.calls[0][2]);
});
