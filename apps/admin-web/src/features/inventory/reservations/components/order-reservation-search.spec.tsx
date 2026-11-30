/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CustomError } from '@/lib/api/customError';
import { reservationsClient } from '@/lib/api/domains/inventory/reservations.client';
import type {
  FulfillmentOrderReservationsResponseDto,
  ReservationOrderCandidateDto,
  ReservationOrderCandidatesResponseDto,
} from '@/lib/types/dto/inventory';
import ReservationsTemplate from '../template';
import {
  canAdvancePage,
  OrderReservationSearch,
} from './order-reservation-search';

let readPermission:
  | { status: 'ready'; allowed: boolean }
  | { status: 'loading' }
  | { status: 'error' } = {
  status: 'ready',
  allowed: true,
};
let detailPermission: typeof readPermission = {
  status: 'ready',
  allowed: true,
};

jest.mock('@/hooks/use-permission', () => ({
  useCan: () => readPermission,
  useCanOpen: () => detailPermission,
}));
jest.mock('./sku-reservation-search', () => ({
  SkuReservationSearch: () => <div>SKU 탭</div>,
}));
jest.mock('./reservations-table', () => ({ ReservationsTable: () => null }));
jest.mock('./summary-table', () => ({ ReservationSummaryTable: () => null }));
jest.mock('./reconcile-reservations-button', () => ({
  ReconcileReservationsButton: () => null,
}));

const first: ReservationOrderCandidateDto = {
  salesOrderId: 'so-a',
  displayOrderNo: '20261130-101',
  channelOrderId: 'channel-a',
  salesChannel: 'naver',
  fulfillmentOrderId: 'fo-a',
  fulfillmentStatus: 'ready',
};
const second: ReservationOrderCandidateDto = {
  salesOrderId: 'so-b',
  displayOrderNo: null,
  channelOrderId: 'channel-b',
  salesChannel: 'coupang',
  fulfillmentOrderId: null,
  fulfillmentStatus: null,
};

function candidates(
  items: ReservationOrderCandidateDto[],
  total = items.length,
  offset = 0
): ReservationOrderCandidatesResponseDto {
  return { items, total, limit: 10, offset };
}

function reservations(
  items: FulfillmentOrderReservationsResponseDto['items'],
  total = items.length,
  offset = 0
): FulfillmentOrderReservationsResponseDto {
  return {
    fulfillmentOrderId: 'fo-a',
    fulfillmentStatus: 'ready',
    items,
    total,
    limit: 20,
    offset,
  };
}

const row: FulfillmentOrderReservationsResponseDto['items'][number] = {
  reservationId: 'reservation-a',
  shipmentLineId: 'line-a',
  boxId: 'box-a-123456',
  boxStatus: 'draft',
  warehouseId: 'warehouse-a',
  skuId: 'sku-a',
  quantity: 2,
  status: 'confirmed',
  countsTowardAvailability: true,
  attentionReasons: ['invalidated_confirmed'],
};

let getOrderCandidates: jest.SpyInstance;
let getReservationsByFulfillmentOrder: jest.SpyInstance;

function renderSearch(template = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });

  const view = render(
    <QueryClientProvider client={queryClient}>
      {template ? <ReservationsTemplate /> : <OrderReservationSearch />}
    </QueryClientProvider>
  );

  return {
    ...view,
    rerenderSearch: () =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <OrderReservationSearch />
        </QueryClientProvider>
      ),
  };
}

function typeOrder(value: string) {
  fireEvent.change(screen.getByLabelText('주문번호'), { target: { value } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: '주문 검색' }));
}

beforeEach(() => {
  readPermission = { status: 'ready', allowed: true };
  detailPermission = { status: 'ready', allowed: true };
  getOrderCandidates = jest.spyOn(reservationsClient, 'getOrderCandidates');
  getReservationsByFulfillmentOrder = jest.spyOn(
    reservationsClient,
    'getReservationsByFulfillmentOrder'
  );
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('입력/수화 직후 요청하지 않고 명시 검색과 후보 선택 뒤에만 FO 예약을 읽는다', async () => {
  getOrderCandidates.mockResolvedValue(
    candidates([Object.assign({}, first, { customerName: '비밀고객' }), second])
  );
  getReservationsByFulfillmentOrder.mockResolvedValue(
    reservations([Object.assign({}, row, { shippingAddress: '비밀주소' })])
  );
  renderSearch();

  expect(getOrderCandidates).not.toHaveBeenCalled();
  expect(getReservationsByFulfillmentOrder).not.toHaveBeenCalled();

  submit();
  expect(await screen.findByText('주문번호를 입력해 주세요.')).toBeTruthy();
  expect(getOrderCandidates).not.toHaveBeenCalled();

  typeOrder(' 20261130-101 ');
  submit();
  expect(
    await screen.findByRole('button', {
      name: /주문 20261130-101 · naver · 채널 ID channel-a · 출고주문 출고 준비/,
    })
  ).toBeTruthy();
  expect(getOrderCandidates).toHaveBeenCalledWith({
    orderNo: '20261130-101',
    limit: 10,
    offset: 0,
  });
  expect(getReservationsByFulfillmentOrder).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole('button', {
      name: /주문 20261130-101 · naver · 채널 ID channel-a · 출고주문 출고 준비/,
    })
  );
  expect(
    await screen.findByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeTruthy();
  expect(getReservationsByFulfillmentOrder).toHaveBeenCalledWith('fo-a', {
    limit: 20,
    offset: 0,
  });
  expect(screen.getByText('주문 20261130-101의 예약')).toBeTruthy();
  expect(screen.getByText(/상자 box-a-12 · 계획 전/)).toBeTruthy();
  expect(screen.getByText(/예약 확정 · 2개/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '상자 상세 보기' }).getAttribute('href')
  ).toBe('/order/fulfillments/fo-a?shipmentId=box-a-123456');
  expect(document.body.textContent).not.toContain('비밀고객');
  expect(document.body.textContent).not.toContain('비밀주소');
});

it('FO가 없는 후보는 별도 안내하며 다른 후보나 입력으로 바꾸면 이전 예약을 즉시 숨긴다', async () => {
  getOrderCandidates.mockResolvedValue(candidates([first, second]));
  getReservationsByFulfillmentOrder.mockResolvedValue(reservations([row]));
  renderSearch();

  typeOrder('channel-a');
  submit();
  fireEvent.click(
    await screen.findByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  );
  expect(
    await screen.findByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeTruthy();

  fireEvent.click(
    screen.getByRole('button', { name: /주문 channel-b .* 출고주문 없음/ })
  );
  expect(
    screen.queryByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeNull();
  expect(
    screen.getByText('이 주문에는 아직 출고주문이 없습니다.')
  ).toBeTruthy();
  expect(getReservationsByFulfillmentOrder).toHaveBeenCalledTimes(1);

  typeOrder('다른 번호');
  expect(
    screen.queryByText('이 주문에는 아직 출고주문이 없습니다.')
  ).toBeNull();
  expect(screen.queryByRole('button', { name: /주문 channel-b/ })).toBeNull();
});

it('후보 0건·권한 403·조회 실패·잘못된 입력을 구분한다', async () => {
  getOrderCandidates.mockResolvedValueOnce(candidates([]));
  const view = renderSearch();

  typeOrder('none');
  submit();
  expect(await screen.findByText(/일치하는 주문이 없습니다/)).toBeTruthy();
  view.unmount();

  getOrderCandidates.mockRejectedValueOnce(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  renderSearch();
  typeOrder('denied');
  submit();
  expect(
    await screen.findByText('주문 후보 조회 권한이 없습니다.')
  ).toBeTruthy();
  cleanup();

  getOrderCandidates.mockRejectedValueOnce(new Error('network'));
  renderSearch();
  typeOrder('failed');
  submit();
  expect(await screen.findByText(/주문 검색에 실패했습니다/)).toBeTruthy();
  cleanup();

  renderSearch();
  typeOrder('x'.repeat(256));
  submit();
  expect(
    screen.getByText('주문번호는 255자 이내로 입력해 주세요.')
  ).toBeTruthy();
  expect(getOrderCandidates).toHaveBeenCalledTimes(3);
});

it('후보 페이지와 예약 페이지를 제한해서 읽고 이전 페이지 결과를 숨긴다', async () => {
  getOrderCandidates.mockResolvedValueOnce(candidates([first], 11, 0));
  getOrderCandidates.mockResolvedValueOnce(candidates([second], 11, 10));
  getReservationsByFulfillmentOrder.mockResolvedValueOnce(
    reservations([row], 21, 0)
  );
  getReservationsByFulfillmentOrder.mockResolvedValueOnce(
    reservations([{ ...row, reservationId: 'reservation-b' }], 21, 20)
  );
  renderSearch();

  typeOrder('channel-a');
  submit();
  fireEvent.click(
    await screen.findByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  );
  expect(
    await screen.findByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '다음 예약' }));
  await waitFor(() =>
    expect(getReservationsByFulfillmentOrder).toHaveBeenCalledWith('fo-a', {
      limit: 20,
      offset: 20,
    })
  );
  expect(await screen.findByText('21–21 / 21')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '다음 주문' }));
  expect(screen.queryByText('주문 20261130-101의 예약')).toBeNull();
  expect(
    await screen.findByRole('button', {
      name: /주문 channel-b .* 출고주문 없음/,
    })
  ).toBeTruthy();
  expect(getOrderCandidates).toHaveBeenLastCalledWith({
    orderNo: 'channel-a',
    limit: 10,
    offset: 10,
  });
});

it('예약 403·일반 실패·진짜 0건과 상세 권한을 분리한다', async () => {
  detailPermission = { status: 'ready', allowed: false };
  getOrderCandidates.mockResolvedValue(candidates([first]));
  getReservationsByFulfillmentOrder.mockRejectedValueOnce(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  getReservationsByFulfillmentOrder.mockRejectedValueOnce(new Error('network'));
  getReservationsByFulfillmentOrder.mockResolvedValueOnce(reservations([]));
  renderSearch();

  typeOrder('channel-a');
  submit();
  fireEvent.click(
    await screen.findByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  );
  expect(
    await screen.findByText('출고주문 예약 조회 권한이 없습니다.')
  ).toBeTruthy();
  expect(
    screen.getByText('출고주문 상세는 별도 조회 권한이 필요합니다.')
  ).toBeTruthy();
  expect(screen.queryByRole('link', { name: '출고주문 상세 보기' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '예약 다시 조회' }));
  expect(
    await screen.findByText(/출고주문 예약 조회에 실패했습니다/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '예약 다시 조회' }));
  expect(
    await screen.findByText('이 출고주문에 확정 예약이 없습니다.')
  ).toBeTruthy();
});

it('탭 왕복 뒤에도 명시 검색 결과를 보존하고 추가 후보 요청을 보내지 않는다', async () => {
  getOrderCandidates.mockResolvedValue(candidates([first]));
  getReservationsByFulfillmentOrder.mockResolvedValue(reservations([]));
  renderSearch(true);

  expect(getOrderCandidates).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '주문번호 검색' }));
  typeOrder('channel-a');
  submit();
  expect(
    await screen.findByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  ).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'SKU 검색' }));
  fireEvent.click(screen.getByRole('button', { name: '주문번호 검색' }));
  expect(
    screen.getByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  ).toBeTruthy();
  expect(getOrderCandidates).toHaveBeenCalledTimes(1);
});

it('재고 조회 권한이 바뀌면 캐시된 후보와 예약을 즉시 숨긴다', async () => {
  getOrderCandidates.mockResolvedValue(candidates([first]));
  getReservationsByFulfillmentOrder.mockResolvedValue(reservations([row]));
  const view = renderSearch();

  typeOrder('channel-a');
  submit();
  fireEvent.click(
    await screen.findByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  );
  expect(
    await screen.findByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeTruthy();

  readPermission = { status: 'ready', allowed: false };
  view.rerenderSearch();
  expect(screen.getByText('재고 예약 조회 권한이 없습니다.')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  ).toBeNull();
  expect(
    screen.queryByText(/무효로 표시됐지만 아직 재고를 잡고 있어요/)
  ).toBeNull();

  readPermission = { status: 'error' };
  view.rerenderSearch();
  expect(screen.getByText(/권한 정보를 불러오지 못했습니다/)).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /주문 20261130-101 .* 출고주문/ })
  ).toBeNull();
  expect(getOrderCandidates).toHaveBeenCalledTimes(1);
});

it('후보와 예약의 다음 페이지는 Core offset 10000 한도를 넘지 않는다', () => {
  expect(canAdvancePage(9_990, 10, 10_050)).toBe(true);
  expect(canAdvancePage(10_000, 10, 10_050)).toBe(false);
  expect(canAdvancePage(9_980, 20, 10_050)).toBe(true);
  expect(canAdvancePage(10_000, 20, 10_050)).toBe(false);
  expect(canAdvancePage(0, 20, 20)).toBe(false);
});
