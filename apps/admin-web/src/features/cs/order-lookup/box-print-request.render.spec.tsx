/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomError } from '@/lib/api/customError';
import {
  waybillPrintRequestsClient,
  type WaybillPrintRequest,
} from '@/lib/api/domains/orders/waybill-print-requests.client';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { OrderBoxWaybills } from './order-box-waybills';

jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));
jest.mock('@/lib/api/domains/orders/waybill-print-requests.client', () => ({
  waybillPrintRequestsClient: {
    request: jest.fn(),
    latest: jest.fn(),
    cancel: jest.fn(),
  },
}));

let held: string[];
jest.mock('@/lib/services/users', () => ({
  useMyPermissions: () => ({
    data: { roles: [], permissions: new Set(held) },
    isError: false,
  }),
}));

const api = jest.mocked(waybillPrintRequestsClient);
const ASK = '창고에 출력 요청';
const WORK_VIEW = ['sales-orders', 'work-view', ['order-a']];
let keys: number;

function saved(over: Partial<WaybillPrintRequest> = {}): WaybillPrintRequest {
  return {
    id: 'req-1',
    shipmentId: 'box-1',
    trackingNo: 'TRACK-ONE',
    requestedAt: '2026-01-02T01:00:00.000Z',
    attempts: 0,
    lastAttemptAt: null,
    outcome: null,
    closedAt: null,
    ...over,
  };
}

const lost = () =>
  new CustomError({ message: '응답을 받지 못했어요.', statusCode: 500 });
const conflict = (code: string) =>
  new CustomError({
    message: `${code}: detail`,
    statusCode: 409,
    response: { code: 'CONFLICT', message: `${code}: detail` },
  });

function setBox(over: Record<string, unknown> = {}) {
  jest.mocked(useOrderWorkView).mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          boxes: [
            {
              shipmentId: 'box-1',
              status: 'planned',
              supplierBox: false,
              otherOrders: false,
              waybill: {
                trackingNo: 'TRACK-ONE',
                carrier: 'HANJIN',
                status: 'registered',
              },
              ...over,
            },
          ],
          uploadedWaybills: [],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
}

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(WORK_VIEW, []);
  const view = render(
    <QueryClientProvider client={client}>
      <OrderBoxWaybills orderId="order-a" />
    </QueryClientProvider>
  );
  return { ...view, client };
}

const ask = (name = ASK) => screen.findByRole('button', { name });

beforeEach(() => {
  jest.resetAllMocks();
  held = ['order.order.read', 'cs.inquiry.read', 'cs.inquiry.write'];
  keys = 0;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => `key-${++keys}`,
  });
  setBox();
  api.latest.mockResolvedValue([]);
});

it('누르면 요청을 남기고 아직 창고가 누르지 않았다고 보여 준다', async () => {
  const { client } = show();
  const button = await ask();
  api.request.mockResolvedValue(saved());
  api.latest.mockResolvedValue([saved()]);
  fireEvent.click(button);

  expect(await screen.findByText(/아직 창고에서 누르지 않았어요/)).toBeTruthy();
  expect(api.request).toHaveBeenCalledWith('box-1', 'key-1');
  // 화면을 연 뒤 송장이 바뀌었을 수 있어 보이는 송장도 다시 읽는다
  expect(client.getQueryState(WORK_VIEW)?.isInvalidated).toBe(true);
  expect(screen.queryByRole('button', { name: ASK })).toBeNull();
});

it.each([
  [
    { attempts: 1, lastAttemptAt: '2026-01-02T02:00:00.000Z' },
    /종이가 나왔는지는 아직 확인 전/,
  ],
  [
    {
      attempts: 1,
      outcome: 'printed' as const,
      closedAt: '2026-01-02T02:00:00.000Z',
    },
    /종이를 확인했어요/,
  ],
  [
    { outcome: 'not_printed' as const, closedAt: '2026-01-02T02:00:00.000Z' },
    /뽑지 않고 닫았어요/,
  ],
  [
    { outcome: 'canceled' as const, closedAt: '2026-01-02T02:00:00.000Z' },
    /요청을 거뒀어요/,
  ],
])('창고 상태 %j 를 그대로 말한다', async (over, copy) => {
  api.latest.mockResolvedValue([saved(over)]);
  const { container } = show();
  expect(await screen.findByText(copy)).toBeTruthy();
  expect(container.textContent).not.toContain('출력 완료');
  // 열린 요청이 있으면 새로 요청하지 않고, 창고가 누른 뒤에는 거둘 수도 없다
  const open = !('outcome' in over);
  expect(screen.queryByRole('button', { name: ASK }) === null).toBe(open);
  expect(screen.queryByRole('button', { name: '요청 거두기' })).toBeNull();
});

it('응답을 잃으면 됐다고도 안 됐다고도 하지 않고 같은 키로 다시 보낸다', async () => {
  show();
  api.request.mockRejectedValueOnce(lost());
  fireEvent.click(await ask());
  expect(
    await screen.findByText(/요청이 남았는지 확인하지 못했어요/)
  ).toBeTruthy();

  api.request.mockResolvedValue(saved());
  api.latest.mockResolvedValue([saved()]);
  fireEvent.click(await ask('같은 요청 다시 보내기'));
  await screen.findByText(/아직 창고에서 누르지 않았어요/);
  expect(api.request.mock.calls.map(([, key]) => key)).toEqual([
    'key-1',
    'key-1',
  ]);
});

it('응답은 잃었지만 요청이 남아 있으면 그 요청을 보여 주고, 그것이 닫힌 뒤에는 새 키로 요청한다', async () => {
  show();
  const button = await ask();
  api.request.mockRejectedValueOnce(lost());
  api.latest.mockResolvedValue([
    saved({ outcome: 'canceled', closedAt: '2026-01-02T02:00:00.000Z' }),
  ]);
  fireEvent.click(button);
  await screen.findByText(/요청을 거뒀어요/);
  expect(screen.queryByText(/남았는지 확인하지 못했어요/)).toBeNull();

  api.request.mockResolvedValue(saved({ id: 'req-2' }));
  api.latest.mockResolvedValue([saved({ id: 'req-2' })]);
  fireEvent.click(await ask());
  await screen.findByText(/아직 창고에서 누르지 않았어요/);
  expect(api.request).toHaveBeenLastCalledWith('box-1', 'key-2');
});

it('거절되면 이유를 말하고 다음에는 새 키로 요청한다', async () => {
  show();
  api.request.mockRejectedValue(conflict('WAYBILL_LABEL_NOT_ALLOCATED'));
  fireEvent.click(await ask());
  const alert = await screen.findByText(/아직 출고 작업을 시작하지 않은 상자/);
  expect(alert.textContent).not.toContain('WAYBILL_');

  fireEvent.click(await ask());
  await waitFor(() =>
    expect(api.request).toHaveBeenLastCalledWith('box-1', 'key-2')
  );
});

it('그사이 창고가 눌렀으면 거두지 못했다고 말하고 새 상태를 읽는다', async () => {
  api.latest.mockResolvedValueOnce([saved()]);
  show();
  const cancel = await ask('요청 거두기');
  api.cancel.mockRejectedValue(conflict('WAYBILL_PRINT_REQUEST_STARTED'));
  api.latest.mockResolvedValue([
    saved({ attempts: 1, lastAttemptAt: '2026-01-02T02:00:00.000Z' }),
  ]);
  fireEvent.click(cancel);
  expect(
    await screen.findByText(/이미 출력을 눌러 거둘 수 없어요/)
  ).toBeTruthy();
  expect(await screen.findByText(/아직 확인 전/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '요청 거두기' })).toBeNull();
});

it('상태를 못 읽으면 요청이 없는 것처럼 보이지 않는다', async () => {
  api.latest.mockRejectedValueOnce(lost());
  show();
  await screen.findByText(/출력 요청 상태를 읽지 못했어요/);
  expect(screen.queryByRole('button', { name: ASK })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '상태 다시 읽기' }));
  expect(await ask()).toBeTruthy();
});

it('읽기 권한만 있으면 상태만 보고, 권한이 없으면 부르지 않고 알린다', async () => {
  held = ['order.order.read', 'fulfillment.shipment.read'];
  api.latest.mockResolvedValue([saved()]);
  const first = show();
  await screen.findByText(/아직 창고에서 누르지 않았어요/);
  expect(screen.queryByRole('button')).toBeNull();
  first.unmount();

  api.latest.mockClear();
  held = ['order.order.read'];
  show();
  expect(await screen.findByText(/권한이 있어야 보입니다/)).toBeTruthy();
  expect(api.latest).not.toHaveBeenCalled();
});

it.each([
  ['입점사 상자', { supplierBox: true }],
  [
    '번호가 없는 송장',
    { waybill: { trackingNo: null, carrier: 'HANJIN', status: 'pending' } },
  ],
  [
    '무효된 송장',
    { waybill: { trackingNo: 'OLD', carrier: 'HANJIN', status: 'voided' } },
  ],
])('%s 에는 요청 단추가 없다', async (_, over) => {
  setBox(over);
  show();
  await screen.findByText(/상자 1/);
  if (!('supplierBox' in over))
    await waitFor(() => expect(api.latest).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: ASK })).toBeNull();
});
