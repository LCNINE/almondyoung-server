/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrderLineGroupDto } from '@/lib/types/dto/matching';
import { useOrderLines } from '@/lib/services/matching';
import { MatchingTable } from './index';

const mockRefetch = jest.fn();
let mockLinesError = false;
let mockCanRun = true;
let mockLines: unknown[] = [];
const mockDialog = jest.fn();

jest.mock('@/lib/services/matching', () => ({
  useOrderLines: jest.fn(() => ({
    data: mockLinesError ? undefined : { data: mockLines, total: 3 },
    isLoading: false,
    isError: mockLinesError,
    refetch: mockRefetch,
  })),
  useChangeMatchingStrategy: jest.fn(),
  useResolveMatching: jest.fn(),
  useUpsertVariantMatching: jest.fn(),
}));
jest.mock('@/lib/services/orders/line-composition', () => ({
  useAssignLineComposition: jest.fn(),
}));
let mockVariants: Map<string, unknown> | undefined;

jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: () => ({ data: mockVariants }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockCanRun }),
}));
jest.mock('../stock-link-dialog', () => ({
  StockLinkDialog: (props: unknown) => {
    mockDialog(props);

    return null;
  },
}));
jest.mock('../../../line-composition/components/existing-lines-dialog', () => ({
  ExistingLinesDialog: () => null,
  useExistingLinesFollowUp: () => ({
    state: null,
    check: jest.fn(),
    close: jest.fn(),
  }),
}));

const group = (over: Partial<OrderLineGroupDto>): OrderLineGroupDto => ({
  salesChannel: 'medusa',
  manualVendor: null,
  variantId: 'v-1',
  productName: '젤 네일',
  lineCount: 3,
  quantity: 4,
  latestOrderDate: '2026-12-01T00:00:00.000Z',
  matchedSkus: [],
  ...over,
});

beforeEach(() => {
  mockVariants = undefined;
});

const renderTable = (groups: OrderLineGroupDto[]) =>
  render(
    <MatchingTable
      groups={groups}
      lineFilters={{ excludeMatched: true }}
      isLoading={false}
      error={null}
    />
  );

it('미연결 묶음은 재고 연결 안 됨과 재고 상품 연결 버튼을 그린다', () => {
  renderTable([group({ matchingStatus: 'pending' })]);

  expect(screen.getByText('재고 연결 안 됨')).toBeTruthy();
  expect(screen.getByRole('button', { name: '재고 상품 연결' })).toBeTruthy();
});

it('연결 묶음은 SKU 줄과 수정 버튼을 그린다', () => {
  renderTable([
    group({
      matchingId: 'm-1',
      matchingStatus: 'matched',
      matchingStrategy: 'variant',
      matchedSkus: [
        { skuId: 's-1', skuName: '젤 10ml', skuCode: '8801', quantity: 2 },
      ],
    }),
  ]);

  expect(screen.getByText('젤 10ml')).toBeTruthy();
  expect(screen.getByText(/×2/)).toBeTruthy();
  expect(screen.getByText('[바코드 8801]')).toBeTruthy();
  expect(screen.getByRole('button', { name: '수정' })).toBeTruthy();
  expect(screen.queryByText('재고 연결 안 됨')).toBeNull();
});

it('건수를 누르면 그 묶음의 주문을 펼친다', async () => {
  renderTable([
    group({
      manualVendor: { id: 'vendor-1', name: '도매몰', site: 'domeggook' },
    }),
  ]);

  await userEvent.click(screen.getByRole('button', { name: /3건/ }));

  expect(screen.getByText('이 상품이 들어간 주문 3건')).toBeTruthy();
  expect(useOrderLines).toHaveBeenLastCalledWith(
    expect.objectContaining({
      excludeMatched: true,
      variantId: 'v-1',
      manualVendorId: 'vendor-1',
      salesChannel: 'medusa',
      limit: 50,
      offset: 0,
    })
  );
});

it('펼친 주문을 못 불러오면 다시 시도 버튼을 보인다', async () => {
  mockLinesError = true;
  renderTable([group({})]);

  await userEvent.click(screen.getByRole('button', { name: /3건/ }));

  expect(screen.getByText('주문을 불러오지 못했습니다')).toBeTruthy();
  expect(screen.queryByText('이 상품이 들어간 주문 3건')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));

  expect(mockRefetch).toHaveBeenCalled();

  mockLinesError = false;
});

it('같은 상품이 다른 판매처 줄에도 있으면 함께 바뀐다고 알린다', () => {
  renderTable([
    group({}),
    group({
      salesChannel: '3pl',
      manualVendor: { id: 'vendor-1', name: '도매몰', site: 'domeggook' },
    }),
  ]);

  expect(screen.getByText('같은 상품: 도매몰 줄도 같이 바뀜')).toBeTruthy();
  expect(screen.getByText('같은 상품: 자사몰 줄도 같이 바뀜')).toBeTruthy();
});

const orderLine = {
  id: 'line-1',
  channelOrderId: 'ORD-1',
  orderDate: '2026-12-01T00:00:00.000Z',
  quantity: 1,
  customerName: '홍길동',
  totalPrice: 1000,
  compositionSource: 'default',
};

describe('이 주문만 다르게 버튼', () => {
  beforeEach(() => {
    mockLines = [orderLine];
  });

  afterEach(() => {
    mockLines = [];
    mockCanRun = true;
  });

  it('권한이 있으면 그린다', async () => {
    renderTable([group({})]);

    await userEvent.click(screen.getByRole('button', { name: /3건/ }));

    expect(
      screen.getByRole('button', { name: '이 주문만 다르게' })
    ).toBeTruthy();
  });

  it('권한이 없으면 그리지 않는다', async () => {
    mockCanRun = false;
    renderTable([group({})]);

    await userEvent.click(screen.getByRole('button', { name: /3건/ }));

    expect(screen.getByText('홍길동')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '이 주문만 다르게' })
    ).toBeNull();
  });
});

it('재고 상품 연결 창에 같은 상품을 쓰는 모든 판매처의 주문 건수를 넘긴다', async () => {
  renderTable([
    group({ matchingStatus: 'pending' }),
    group({
      salesChannel: '3pl',
      lineCount: 2,
      manualVendor: { id: 'vendor-1', name: '도매몰', site: 'domeggook' },
    }),
  ]);

  await userEvent.click(
    screen.getAllByRole('button', { name: '재고 상품 연결' })[0]
  );

  expect(mockDialog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      target: expect.objectContaining({
        mode: 'variant',
        label: '자사몰 · 젤 네일 (옵션 없음)',
      }),
    })
  );
});

it('이 주문만 다르게는 주문 번호를 붙인 주문 단위 창을 연다', async () => {
  mockLines = [{ ...orderLine, salesOrderId: 'so-1', matchedSkus: [] }];
  renderTable([group({})]);

  await userEvent.click(screen.getByRole('button', { name: /3건/ }));
  await userEvent.click(
    screen.getByRole('button', { name: '이 주문만 다르게' })
  );

  expect(mockDialog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      target: expect.objectContaining({
        mode: 'line',
        label: '자사몰 · 젤 네일 (옵션 없음) · 주문 ORD-1',
      }),
    })
  );

  mockLines = [];
});

it('자사몰은 옵션 코드를, 다른 판매처는 판매처 상품 코드를 판매처상품코드에 그린다', () => {
  mockVariants = new Map([
    [
      'v-1',
      {
        id: 'v-1',
        masterId: 'm-1',
        masterName: '젤 네일',
        variantName: 'P0000ABC000A',
        variantCode: 'P0000ABC000A',
      },
    ],
  ]);
  renderTable([
    group({ channelProductId: 'simple-product-x' }),
    group({ salesChannel: 'naver', channelProductId: '8812345' }),
  ]);

  expect(screen.getByText('P0000ABC000A')).toBeTruthy();
  expect(screen.getByText('8812345')).toBeTruthy();
  expect(screen.queryByText('simple-product-x')).toBeNull();
});
