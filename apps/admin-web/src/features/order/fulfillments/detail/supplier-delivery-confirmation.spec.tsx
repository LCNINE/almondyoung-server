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

jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/lib/api/domains/orders/supplier-delivery.client', () => ({
  supplierDeliveryClient: {
    confirm: (...args: unknown[]) => mockConfirm(...args),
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
  nextKey = 0;
});

function renderConfirmation() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

  render(
    <QueryClientProvider client={queryClient}>
      <SupplierDeliveryConfirmation shipment={shipment} />
    </QueryClientProvider>
  );

  return invalidate;
}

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
