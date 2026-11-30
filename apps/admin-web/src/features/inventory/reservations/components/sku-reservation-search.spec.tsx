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
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { warehousesClient } from '@/lib/api/domains/inventory/warehouses.client';
import { reservationsClient } from '@/lib/api/domains/inventory/reservations.client';
import type {
  ReservationDto,
  SkuResponseDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import ReservationsTemplate from '../template';
import { SkuReservationSearch } from './sku-reservation-search';

jest.mock('./reservations-table', () => ({
  ReservationsTable: ({ data }: { data: ReservationDto[] }) => (
    <div>예약 {data.length}건</div>
  ),
}));
jest.mock('./summary-table', () => ({ ReservationSummaryTable: () => null }));
jest.mock('./reconcile-reservations-button', () => ({
  ReconcileReservationsButton: () => null,
}));

const sku = {
  id: 'sku-internal-id',
  name: '점검 상품',
  code: 'SKU-01',
} as SkuResponseDto;
const warehouses = [
  { id: 'warehouse-1', name: '첫 창고' },
  { id: 'warehouse-2', name: '둘째 창고' },
] as WarehouseDto[];
const response = (
  items: SkuResponseDto[],
  total = items.length,
  q = 'SKU-01'
) => ({
  items,
  total,
  limit: 10,
  offset: 0,
  q,
});

let searchAdvanced: jest.SpyInstance;
let getReservationsBySku: jest.SpyInstance;
let getWarehouses: jest.SpyInstance;

function renderSearch() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <SkuReservationSearch />
    </QueryClientProvider>
  );
}

function renderTemplate() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 5 * 60 * 1000,
        refetchOnWindowFocus: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ReservationsTemplate />
    </QueryClientProvider>
  );
}

function typeQuery(value: string) {
  fireEvent.change(screen.getByLabelText('상품명·SKU 코드·바코드'), {
    target: { value },
  });
}

function submitQuery() {
  fireEvent.click(screen.getByRole('button', { name: '상품 검색' }));
}

async function chooseWarehouse(value: string) {
  await screen.findByRole('option', { name: '전체 창고' });
  fireEvent.change(screen.getByLabelText('창고'), { target: { value } });
}

beforeEach(() => {
  searchAdvanced = jest.spyOn(skusClient, 'searchAdvanced');
  getWarehouses = jest.spyOn(warehousesClient, 'getWarehouses');
  getWarehouses.mockResolvedValue(warehouses);
  getReservationsBySku = jest.spyOn(reservationsClient, 'getReservationsBySku');
  getReservationsBySku.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('searches only on submit, then waits for an explicit choice before requesting reservations', async () => {
  searchAdvanced.mockResolvedValue(response([sku]));
  renderSearch();

  typeQuery(' SKU-01 ');
  expect(searchAdvanced).not.toHaveBeenCalled();
  expect(getReservationsBySku).not.toHaveBeenCalled();

  submitQuery();

  expect(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  ).toBeTruthy();
  expect(searchAdvanced).toHaveBeenCalledWith({
    q: 'SKU-01',
    limit: 10,
    offset: 0,
  });
  expect(getReservationsBySku).not.toHaveBeenCalled();
  expect(screen.getByLabelText('창고')).toHaveProperty('value', '');
  expect(
    screen.getByRole('button', { name: '점검 상품 (SKU-01)' })
  ).toHaveProperty('disabled', true);

  await chooseWarehouse('all');
  expect(getReservationsBySku).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '점검 상품 (SKU-01)' }));

  await waitFor(() =>
    expect(getReservationsBySku).toHaveBeenCalledWith(
      'sku-internal-id',
      undefined
    )
  );
  expect(
    await screen.findByText(
      '선택한 상품과 창고 조건에 해당하는 예약이 없습니다.'
    )
  ).toBeTruthy();
});

it('hides an old selection and reservation when the query changes, including a late search response', async () => {
  searchAdvanced.mockResolvedValueOnce(response([sku]));
  getReservationsBySku.mockResolvedValue([{ id: 'reservation-1' }]);
  renderSearch();

  typeQuery('SKU-01');
  submitQuery();
  await chooseWarehouse('all');
  fireEvent.click(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  );
  expect(await screen.findByText('예약 1건')).toBeTruthy();

  typeQuery('다른 상품');

  expect(screen.queryByText('예약 1건')).toBeNull();
  expect(
    screen.queryByRole('button', { name: '점검 상품 (SKU-01)' })
  ).toBeNull();

  let resolveLate!: (value: ReturnType<typeof response>) => void;
  searchAdvanced.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveLate = resolve;
    })
  );
  submitQuery();
  typeQuery('새 검색어');
  resolveLate(response([sku], 1, '다른 상품'));

  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: '점검 상품 (SKU-01)' })
    ).toBeNull()
  );
  expect(getReservationsBySku).toHaveBeenCalledTimes(1);
});

it('distinguishes unsupported search, denied access, failure, no products, and too many candidates', async () => {
  searchAdvanced.mockResolvedValueOnce(response([sku], 1, ''));
  const view = renderSearch();
  typeQuery('SKU-01');
  submitQuery();
  expect(
    await screen.findByText(/서버가 이 상품 검색을 지원하지 않아/)
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: '점검 상품 (SKU-01)' })
  ).toBeNull();
  view.unmount();

  searchAdvanced.mockRejectedValueOnce(
    new CustomError({ message: 'denied', statusCode: 403 })
  );
  renderSearch();
  typeQuery('SKU-01');
  submitQuery();
  expect(await screen.findByText(/상품 조회 권한이 없습니다/)).toBeTruthy();
  cleanup();

  searchAdvanced.mockRejectedValueOnce(new Error('network'));
  renderSearch();
  typeQuery('SKU-01');
  submitQuery();
  expect(await screen.findByText(/상품 검색에 실패했습니다/)).toBeTruthy();
  cleanup();

  searchAdvanced.mockResolvedValueOnce(response([]));
  renderSearch();
  typeQuery('SKU-01');
  submitQuery();
  expect(await screen.findByText(/찾은 상품이 없습니다/)).toBeTruthy();
  cleanup();

  searchAdvanced.mockResolvedValueOnce(response([sku], 11));
  renderSearch();
  typeQuery('SKU-01');
  submitQuery();
  expect(
    await screen.findByText(/검색어를 더 좁혀 다시 검색해 주세요/)
  ).toBeTruthy();
  expect(getReservationsBySku).not.toHaveBeenCalled();
});

it('clears old reservations when the warehouse changes without searching again', async () => {
  searchAdvanced.mockResolvedValue(response([sku]));
  getReservationsBySku.mockResolvedValue([{ id: 'reservation-1' }]);
  renderSearch();

  typeQuery('SKU-01');
  submitQuery();
  await chooseWarehouse('all');
  fireEvent.click(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  );
  expect(await screen.findByText('예약 1건')).toBeTruthy();

  fireEvent.change(screen.getByLabelText('창고'), {
    target: { value: 'warehouse:warehouse-2' },
  });

  expect(screen.queryByText('예약 1건')).toBeNull();
  expect(
    screen.getByText(/예약을 보려면 상품을 다시 선택해 주세요/)
  ).toBeTruthy();
  expect(searchAdvanced).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: '점검 상품 (SKU-01)' }));
  await waitFor(() =>
    expect(getReservationsBySku).toHaveBeenCalledWith(
      'sku-internal-id',
      'warehouse-2'
    )
  );
});

it('keeps warehouse loading and an empty list distinct from an empty reservation result', async () => {
  let resolveWarehouses!: (value: WarehouseDto[]) => void;
  getWarehouses.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveWarehouses = resolve;
    })
  );
  searchAdvanced.mockResolvedValue(response([sku]));
  const view = renderSearch();

  expect(screen.getByText('창고 목록을 불러오고 있습니다.')).toBeTruthy();
  expect(screen.getByLabelText('창고')).toHaveProperty('disabled', true);
  typeQuery('SKU-01');
  submitQuery();
  expect(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  ).toHaveProperty('disabled', true);
  expect(getReservationsBySku).not.toHaveBeenCalled();

  resolveWarehouses(warehouses);
  await screen.findByRole('option', { name: '전체 창고' });
  expect(screen.getByLabelText('창고')).toHaveProperty('value', '');
  expect(getReservationsBySku).not.toHaveBeenCalled();
  view.unmount();

  getWarehouses.mockResolvedValueOnce([]);
  renderSearch();
  expect(await screen.findByText(/등록된 창고가 없습니다/)).toBeTruthy();
  expect(
    screen.queryByText('선택한 상품과 창고 조건에 해당하는 예약이 없습니다.')
  ).toBeNull();
  expect(screen.getByLabelText('창고')).toHaveProperty('disabled', true);
});

it('distinguishes warehouse permission denial and load failure, with a working retry', async () => {
  getWarehouses
    .mockRejectedValueOnce(
      new CustomError({ message: 'denied', statusCode: 403 })
    )
    .mockResolvedValueOnce(warehouses);
  const view = renderSearch();

  expect(
    await screen.findByText(/창고 목록 조회 권한이 없습니다/)
  ).toBeTruthy();
  expect(screen.getByLabelText('창고')).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('button', { name: '창고 목록 다시 조회' }));
  await screen.findByRole('option', { name: '전체 창고' });
  expect(getWarehouses).toHaveBeenCalledTimes(2);
  view.unmount();

  getWarehouses.mockRejectedValueOnce(new Error('network'));
  renderSearch();
  expect(
    await screen.findByText(/창고 목록을 불러오지 못했습니다/)
  ).toBeTruthy();
  expect(
    screen.queryByText('선택한 상품과 창고 조건에 해당하는 예약이 없습니다.')
  ).toBeNull();
});

it('distinguishes reservation denial and lets a failed lookup recover', async () => {
  searchAdvanced.mockResolvedValue(response([sku]));
  getReservationsBySku
    .mockRejectedValueOnce(
      new CustomError({ message: 'denied', statusCode: 403 })
    )
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce([{ id: 'reservation-1' }]);
  renderSearch();

  typeQuery('SKU-01');
  submitQuery();
  await chooseWarehouse('all');
  fireEvent.click(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  );

  expect(
    await screen.findByText('선택한 상품의 예약 조회 권한이 없습니다.')
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '예약 다시 조회' }));

  expect(
    await screen.findByText(/선택한 상품의 예약 조회에 실패했습니다/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '예약 다시 조회' }));

  expect(await screen.findByText('예약 1건')).toBeTruthy();
  expect(getReservationsBySku).toHaveBeenCalledTimes(3);
});

it('keeps the SKU choice and result across tab visits without hidden requests', async () => {
  searchAdvanced.mockResolvedValue(response([sku]));
  getReservationsBySku.mockResolvedValue([{ id: 'reservation-1' }]);
  renderTemplate();

  typeQuery('SKU-01');
  submitQuery();
  await chooseWarehouse('all');
  fireEvent.click(
    await screen.findByRole('button', { name: '점검 상품 (SKU-01)' })
  );
  expect(await screen.findByText('예약 1건')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Target 검색' }));
  fireEvent.click(screen.getByRole('button', { name: '창고 요약' }));

  expect(searchAdvanced).toHaveBeenCalledTimes(1);
  expect(getReservationsBySku).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'SKU 검색' }));

  expect(screen.getByLabelText('상품명·SKU 코드·바코드')).toHaveProperty(
    'value',
    'SKU-01'
  );
  expect(screen.getByText('예약 1건')).toBeTruthy();
  expect(searchAdvanced).toHaveBeenCalledTimes(1);
  expect(getReservationsBySku).toHaveBeenCalledTimes(1);
});
