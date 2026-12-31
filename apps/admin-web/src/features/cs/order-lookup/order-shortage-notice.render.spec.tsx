/**
 * @jest-environment jsdom
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { orders } from '@/lib/api/domains';
import type { ReserveShortageView } from '@/lib/api/domains/orders/order-progress.shape';
import type { ShipmentAdminSummary } from '@/lib/types/dto/fulfillment';
import { OrderShortageNotice } from './order-shortage-notice';

const mockPermissions = new Set<string>();

jest.mock('@/lib/api/domains', () => ({
  orders: {
    picking: { handoffV2: jest.fn() },
    progress: { shortage: jest.fn() },
    fulfillmentOrder: { splitUnreservedShipment: jest.fn() },
  },
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('@/hooks/use-permission', () => {
  const canRun = (action: { permission: readonly string[] }) =>
    action.permission.some((p) => mockPermissions.has(p));
  return {
    usePermissionCheck: () => ({ canRun }),
    useCanRun: (action: { permission: readonly string[] }) => ({
      status: 'ready',
      allowed: canRun(action),
    }),
    useCanOpen: () => ({ status: 'ready', allowed: true }),
  };
});

const readShortage = jest.mocked(orders.progress.shortage);
const splitBox = jest.mocked(orders.fulfillmentOrder.splitUnreservedShipment);

const box = (
  over: Partial<ShipmentAdminSummary> = {}
): ShipmentAdminSummary => ({
  id: 'box-aaaa-1',
  status: 'draft',
  warehouseId: 'wh-1',
  supplierId: null,
  manifestVersion: 3,
  reservationVersion: 1,
  totalQty: 5,
  reservedQty: 2,
  inspectedQty: 0,
  recoveryCode: null,
  allocationTier: 'normal',
  fulfillmentOrderIds: ['fo-1'],
  ...over,
});
const shortage = (
  over: Partial<ReserveShortageView> = {}
): ReserveShortageView => ({
  shipmentId: 'box-aaaa-1',
  manifestVersion: 3,
  consolidated: false,
  splittable: true,
  skuKinds: 2,
  shortSkuKinds: 1,
  items: [
    {
      skuId: 'sku-1',
      skuName: '모의 집게',
      shortQty: 3,
      expectedArrival: null,
    },
  ],
  ...over,
});

function show(boxes: ShipmentAdminSummary[], onReloadBoxes = jest.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const ui = (next: ShipmentAdminSummary[]) => (
    <QueryClientProvider client={client}>
      <OrderShortageNotice
        orderId="so-1"
        fulfillmentOrderId="fo-1"
        boxes={next}
        onReloadBoxes={onReloadBoxes}
      />
    </QueryClientProvider>
  );
  const view = render(ui(boxes));
  return {
    client,
    onReloadBoxes,
    rerender: (next: ShipmentAdminSummary[]) => view.rerender(ui(next)),
  };
}

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: () => '00000000-0000-4000-8000-000000000001',
});

beforeEach(() => {
  readShortage.mockReset();
  splitBox.mockReset();
  mockPermissions.clear();
  mockPermissions.add('fulfillment.warehouse.operate');
});

it.each([
  ['재고를 다 잡은 상자', { reservedQty: 5 }],
  ['계획이 끝난 상자', { status: 'planned' }],
  ['복구를 기다리는 상자', { recoveryCode: 'X' }],
  ['공급처가 보내는 상자', { supplierId: 'sup-1' }],
  ['배정에서 뺀 상자', { allocationTier: 'hold' as const }],
])('%s만 있으면 부족을 읽지도 보이지도 않는다', (_, over) => {
  show([box(over)]);

  expect(readShortage).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: '모자란 상품' })).toBeNull();
});

it('모자란 상품과 수량을 보이고, 있는 것 먼저를 상자 버전과 함께 보낸다', async () => {
  readShortage.mockResolvedValue(shortage());
  splitBox.mockResolvedValue({} as never);
  const user = userEvent.setup();
  const { client } = show([box()]);
  const invalidate = jest.spyOn(client, 'invalidateQueries');

  expect(await screen.findByText('모의 집게')).toBeTruthy();
  expect(screen.getByText('3개 부족')).toBeTruthy();
  expect(screen.getByText('입고 예정일 없음')).toBeTruthy();
  expect(readShortage).toHaveBeenCalledWith('so-1');

  await user.click(screen.getByRole('button', { name: '있는 것 먼저' }));
  await user.type(screen.getByRole('textbox'), '고객 요청');
  await user.click(screen.getByRole('button', { name: '나눠 보내기' }));

  await waitFor(() =>
    expect(splitBox).toHaveBeenCalledWith(
      'box-aaaa-1',
      { expectedManifestVersion: 3, reason: '고객 요청' },
      '00000000-0000-4000-8000-000000000001'
    )
  );
  // 상자 목록·상태 띠·할 수 있는 일이 나눈 뒤의 값으로 바뀐다
  await waitFor(() => {
    for (const queryKey of [
      ['fulfillments'],
      ['sales-orders', 'work-view'],
      ['order-action-readiness'],
    ]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
  });
});

it('못 읽으면 부족이 없다고 하지 않고 다시 확인하게 한다', async () => {
  readShortage.mockRejectedValueOnce(new Error('x'));
  readShortage.mockResolvedValueOnce(shortage());
  const user = userEvent.setup();
  show([box()]);

  expect(
    await screen.findByText('모자란 상품을 확인하지 못했어요.')
  ).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '다시 확인' }));

  expect(await screen.findByText('모의 집게')).toBeTruthy();
  expect(screen.queryByText('모자란 상품을 확인하지 못했어요.')).toBeNull();
});

it('서버가 부족이 없다고 하면 상자를 다시 읽게 한다', async () => {
  readShortage.mockResolvedValue(null);
  const user = userEvent.setup();
  const { onReloadBoxes } = show([box()]);

  expect(
    await screen.findByText('그 사이 상자나 재고가 바뀌었어요.')
  ).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '다시 확인' }));
  expect(onReloadBoxes).toHaveBeenCalledTimes(1);
});

it('상자의 예약이 바뀌면 부족도 다시 읽는다', async () => {
  readShortage.mockResolvedValue(shortage());
  const { rerender } = show([box()]);
  await screen.findByText('3개 부족');

  readShortage.mockResolvedValue(
    shortage({
      items: [
        {
          skuId: 'sku-1',
          skuName: '모의 집게',
          shortQty: 1,
          expectedArrival: null,
        },
      ],
    })
  );
  await act(async () => rerender([box({ reservedQty: 4 })]));

  expect(await screen.findByText('1개 부족')).toBeTruthy();
});

it('기다리는 상자가 새로 생기면 한 번만 읽는다', async () => {
  readShortage.mockResolvedValue(shortage());
  const { rerender } = show([box({ reservedQty: 5 })]);

  await act(async () => rerender([box()]));

  expect(await screen.findByText('모의 집게')).toBeTruthy();
  expect(readShortage).toHaveBeenCalledTimes(1);
});

it('나누기 창을 연 채 예약이 바뀌어도 창과 요청 키가 남는다', async () => {
  let keys = 0;
  jest
    .spyOn(globalThis.crypto, 'randomUUID')
    .mockImplementation(() => `00000000-0000-4000-8000-00000000000${++keys}`);
  readShortage.mockResolvedValue(shortage());
  splitBox.mockRejectedValueOnce(new Error('network'));
  splitBox.mockResolvedValueOnce({} as never);
  const user = userEvent.setup();
  const { rerender } = show([box()]);

  await user.click(await screen.findByRole('button', { name: '있는 것 먼저' }));
  await user.type(screen.getByRole('textbox'), '고객 요청');
  await user.click(screen.getByRole('button', { name: '나눠 보내기' }));
  await waitFor(() => expect(splitBox).toHaveBeenCalledTimes(1));

  let answer: (value: ReserveShortageView) => void = () => {};
  readShortage.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  await act(async () => rerender([box({ reservedQty: 3 })]));
  expect(readShortage).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('textbox')).toHaveProperty('value', '고객 요청');
  await act(async () => answer(shortage()));

  await user.click(screen.getByRole('button', { name: '나눠 보내기' }));
  await waitFor(() => expect(splitBox).toHaveBeenCalledTimes(2));
  expect(splitBox.mock.calls[1][2]).toBe(splitBox.mock.calls[0][2]);
});

it('나눌 권한이 없으면 누구에게 넘기는지 적는다', async () => {
  mockPermissions.clear();
  readShortage.mockResolvedValue(shortage());
  show([box()]);

  expect(
    await screen.findByText(/창고 출고 작업 권한이 필요해요/)
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: '있는 것 먼저' })).toBeNull();
});

it('기다리는 상자가 둘이면 어느 상자의 값인지 밝힌다', async () => {
  readShortage.mockResolvedValue(shortage());
  show([box(), box({ id: 'box-bbbb-2' })]);

  expect(
    await screen.findByText(/재고를 기다리는 상자가 2개예요/)
  ).toBeTruthy();
});

it('값이 배정에서 뺀 상자의 것이면 나누기 대신 순위 바꾸기로 보낸다', async () => {
  readShortage.mockResolvedValue(shortage({ shipmentId: 'box-held' }));
  show([box({ id: 'box-held', allocationTier: 'hold' }), box()]);

  expect(await screen.findByText(/재고 배정에서 뺀 상자예요/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '있는 것 먼저' })).toBeNull();
});
