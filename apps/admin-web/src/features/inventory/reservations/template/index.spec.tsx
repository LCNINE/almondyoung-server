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
jest.mock('../components/summary-table', () => ({
  ReservationSummaryTable: ({ data }: { data: unknown[] }) => (
    <div>{data.length ? `요약 ${data.length}건` : '예약 통계가 없습니다.'}</div>
  ),
}));

const warehouseId = '00000000-0000-4000-8000-000000001643';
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

function openSummary() {
  fireEvent.click(screen.getByRole('button', { name: '창고 요약' }));
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: /^검색$/ }));
}

beforeEach(() => {
  getReservationSummary = jest.spyOn(
    reservationsClient,
    'getReservationSummary'
  );
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('빈값과 비UUID는 요약 GET 없이 창고 선택 경로를 안내한다', async () => {
  getReservationSummary.mockResolvedValue([]);
  renderTemplate();
  openSummary();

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

it('입력이 바뀌면 이전 요약을 즉시 숨기고 제출 전 GET을 보내지 않는다', async () => {
  getReservationSummary.mockResolvedValue([{ skuId: 'sku-a' }]);
  renderTemplate();
  openSummary();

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

it('403은 빈 요약과 구분해 권한 안내를 표시한다', async () => {
  getReservationSummary.mockRejectedValue(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  renderTemplate();
  openSummary();

  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: warehouseId },
  });
  submit();
  expect(
    await screen.findByText(/창고 예약 요약 조회 권한이 없습니다/)
  ).toBeTruthy();
  expect(screen.queryByText('예약 통계가 없습니다.')).toBeNull();
});

it('일반 실패는 빈 요약과 구분해 재조회 안내를 표시한다', async () => {
  getReservationSummary.mockRejectedValue(new Error('network'));
  renderTemplate();
  openSummary();

  fireEvent.change(screen.getByPlaceholderText('창고 ID 입력'), {
    target: { value: warehouseId },
  });
  submit();
  expect(
    await screen.findByText(/창고 예약 요약 조회에 실패했습니다/)
  ).toBeTruthy();
  expect(screen.queryByText('예약 통계가 없습니다.')).toBeNull();
});
