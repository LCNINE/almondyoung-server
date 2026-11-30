/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { reservationsClient } from '@/lib/api/domains/inventory/reservations.client';
import { CustomError } from '@/lib/api/customError';
import ReservationsTemplate from '.';

jest.mock('../components/sku-reservation-search', () => ({
  SkuReservationSearch: () => <div>SKU 검색 내용</div>,
}));
jest.mock('../components/order-reservation-search', () => ({
  OrderReservationSearch: () => <div>주문번호 검색 내용</div>,
}));
jest.mock('../components/reconcile-reservations-button', () => ({
  ReconcileReservationsButton: () => null,
}));
jest.mock('../components/reservations-table', () => ({
  ReservationsTable: ({ data }: { data: unknown[] }) => (
    <div>
      {data.length ? `예약 ${data.length}건` : '예약 데이터가 없습니다.'}
    </div>
  ),
}));
jest.mock('../components/summary-table', () => ({
  ReservationSummaryTable: ({ data }: { data: unknown[] }) => (
    <div>{data.length ? `요약 ${data.length}건` : '예약 통계가 없습니다.'}</div>
  ),
}));

const targetId = '00000000-0000-4000-8000-000000001642';
const warehouseId = '00000000-0000-4000-8000-000000001643';

let getReservationsByTarget: jest.SpyInstance;
let getReservationSummary: jest.SpyInstance;

function renderTemplate() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ReservationsTemplate />
    </QueryClientProvider>
  );
}

function openTab(name: 'Target 검색' | '창고 요약') {
  fireEvent.click(screen.getByRole('button', { name }));
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: /^검색$/ }));
}

beforeEach(() => {
  getReservationsByTarget = jest.spyOn(
    reservationsClient,
    'getReservationsByTarget'
  );
  getReservationSummary = jest.spyOn(
    reservationsClient,
    'getReservationSummary'
  );
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('Target 빈값과 비UUID는 조회하지 않고 입력 방법을 안내한다', async () => {
  getReservationsByTarget.mockResolvedValue([]);
  renderTemplate();
  openTab('Target 검색');

  expect(getReservationsByTarget).not.toHaveBeenCalled();
  submit();
  expect(screen.getByText(/대상 ID는 UUID 형식의 내부 번호/)).toBeTruthy();
  expect(screen.getByText(/주문번호 검색 탭/)).toBeTruthy();
  expect(screen.queryByText('예약 데이터가 없습니다.')).toBeNull();

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: '주문-123' },
  });
  submit();
  expect(getReservationsByTarget).not.toHaveBeenCalled();
  expect(screen.queryByText('예약 데이터가 없습니다.')).toBeNull();

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: ` ${targetId} ` },
  });
  submit();
  await waitFor(() =>
    expect(getReservationsByTarget).toHaveBeenCalledWith(
      'FULFILLMENT_ORDER',
      targetId
    )
  );
  expect(await screen.findByText('예약 데이터가 없습니다.')).toBeTruthy();
});

it('창고 요약의 빈값과 비UUID는 조회하지 않고 창고 선택 경로를 안내한다', async () => {
  getReservationSummary.mockResolvedValue([]);
  renderTemplate();
  openTab('창고 요약');

  submit();
  expect(screen.getByText(/창고 ID는 UUID 형식의 내부 번호/)).toBeTruthy();
  expect(screen.getByText(/SKU 검색 탭에서 창고를 선택/)).toBeTruthy();
  expect(getReservationSummary).not.toHaveBeenCalled();
  expect(screen.queryByText('예약 통계가 없습니다.')).toBeNull();

  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: '창고 이름' },
  });
  submit();
  expect(getReservationSummary).not.toHaveBeenCalled();

  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: ` ${warehouseId} ` },
  });
  submit();
  await waitFor(() =>
    expect(getReservationSummary).toHaveBeenCalledWith(warehouseId)
  );
  expect(await screen.findByText('예약 통계가 없습니다.')).toBeTruthy();
});

it('입력이나 대상 타입이 바뀌면 이전 결과를 즉시 숨기고 새 GET은 제출 전까지 보내지 않는다', async () => {
  getReservationsByTarget.mockResolvedValue([{ id: 'reservation-a' }]);
  getReservationSummary.mockResolvedValue([{ skuId: 'sku-a' }]);
  renderTemplate();
  openTab('Target 검색');

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: targetId },
  });
  submit();
  expect(await screen.findByText('예약 1건')).toBeTruthy();

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: '다른 값' },
  });
  expect(screen.queryByText('예약 1건')).toBeNull();
  expect(getReservationsByTarget).toHaveBeenCalledTimes(1);

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: targetId },
  });
  submit();
  expect(await screen.findByText('예약 1건')).toBeTruthy();
  const callsAfterSearch = getReservationsByTarget.mock.calls.length;
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'MOVEMENT_TASK' },
  });
  expect(screen.queryByText('예약 1건')).toBeNull();
  expect(getReservationsByTarget).toHaveBeenCalledTimes(callsAfterSearch);

  openTab('창고 요약');
  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: warehouseId },
  });
  submit();
  expect(await screen.findByText('요약 1건')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: '다른 창고' },
  });
  expect(screen.queryByText('요약 1건')).toBeNull();
  expect(getReservationSummary).toHaveBeenCalledTimes(1);
});

it('403과 일반 실패를 진짜 0건과 구분한다', async () => {
  getReservationsByTarget.mockRejectedValue(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  getReservationSummary.mockRejectedValue(new Error('network'));
  renderTemplate();
  openTab('Target 검색');

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: targetId },
  });
  submit();
  expect(
    await screen.findByText(/대상 예약 조회 권한이 없습니다/)
  ).toBeTruthy();
  expect(screen.queryByText('예약 데이터가 없습니다.')).toBeNull();

  openTab('창고 요약');
  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: warehouseId },
  });
  submit();
  expect(
    await screen.findByText(/창고 예약 요약 조회에 실패했습니다/)
  ).toBeTruthy();
  expect(screen.queryByText('예약 통계가 없습니다.')).toBeNull();
});

it('두 탭 모두 403과 일반 실패를 각각 안내한다', async () => {
  getReservationsByTarget.mockRejectedValue(new Error('network'));
  getReservationSummary.mockRejectedValue(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  renderTemplate();
  openTab('Target 검색');

  fireEvent.change(screen.getByPlaceholderText('대상 ID 입력'), {
    target: { value: targetId },
  });
  submit();
  expect(await screen.findByText(/대상 예약 조회에 실패했습니다/)).toBeTruthy();

  openTab('창고 요약');
  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: warehouseId },
  });
  submit();
  expect(
    await screen.findByText(/창고 예약 요약 조회 권한이 없습니다/)
  ).toBeTruthy();
});
