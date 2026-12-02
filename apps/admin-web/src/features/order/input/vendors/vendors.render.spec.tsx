/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OrderInputTemplate from './index';

const VENDOR = '11111111-1111-4111-8111-111111111111';
const mockPull = jest.fn();
const vendor = (id: string, name: string, isActive: boolean) => ({
  id,
  name,
  categoryId: isActive ? 'c1' : null,
  site: 'cafe24',
  siteUrl: '',
  code: '',
  feeRate: 0,
  loginId: '',
  memo: '',
  isActive,
  columnMapping: null,
});
const mockVendors = () => ({
  data: [
    vendor(VENDOR, '예시거래처', true),
    vendor('off', '쉬는거래처', false),
  ],
});
const count = (orderCount: number, amount: number) => ({ orderCount, amount });
const mockSummary = () => ({
  data: {
    channels: [
      { channel: 'medusa', ...count(10, 1000) },
      { channel: 'naver', ...count(0, 0) },
      { channel: 'coupang', ...count(5, 500) },
    ],
    vendors: [{ vendorId: VENDOR, ...count(2, 200) }],
    unassigned: count(1, 100),
    total: count(18, 1800),
  },
});
const mockStatus = {
  data: [
    {
      channel: 'coupang',
      active: true,
      running: false,
      lastRunAt: '2026-12-01T05:10:00Z',
      status: 'success',
    },
  ],
  dataUpdatedAt: new Date('2026-12-01T05:40:00Z').getTime(),
  refetch: jest.fn(),
};

jest.mock('@/hooks/use-permission', () => ({
  useCan: () => ({ status: 'ready', allowed: false }),
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/components/auth/can', () => ({ CanOpen: () => null }));
jest.mock('@/lib/services/orders', () => ({ useCreateSalesOrder: jest.fn() }));
jest.mock('@/lib/services/channel/mutations', () => ({
  useRunOrderCollection: jest.fn(),
}));
jest.mock('@/lib/services/channel/queries', () => ({
  useQuarantineSummary: () => ({}),
  useMismatchSummary: () => ({}),
}));
jest.mock('@/lib/services/orders/order-inputs', () => ({
  useManualOrderVendorCategories: () => ({
    data: [
      { id: 'c1', name: '예시분류', vendorCount: 1 },
      { id: 'c2', name: '빈분류', vendorCount: 0 },
    ],
  }),
  useManualOrderVendors: () => mockVendors(),
  useOrderInputSummary: () => mockSummary(),
  useRefreshOrderInputs: () => jest.fn(),
  useSaveManualOrderVendor: jest.fn(),
  useSaveOrderColumnMapping: jest.fn(),
}));
jest.mock('./use-pull-orders', () => ({
  usePullOrders: () => ({
    status: mockStatus,
    outcomes: [],
    isPulling: () => false,
    pull: mockPull,
  }),
}));
jest.mock('./vendor-dialog', () => ({
  VendorDialog: () => null,
}));
jest.mock('./category-dialog', () => ({ CategoryDialog: () => null }));
jest.mock('../column-mapping', () => ({ ColumnMappingDialog: () => null }));

beforeEach(() => mockPull.mockReset());

describe('주문 입력', () => {
  it('판매처마다 건수를 보이고 그 조건의 주문내역으로 잇는다', () => {
    render(<OrderInputTemplate />);

    const href = screen
      .getByRole('link', { name: '2건 (200원)' })
      .getAttribute('href');

    expect(href).toContain(`manualVendorId=${VENDOR}`);
    expect(href).toContain('type=all');
    expect(screen.getByText('1,800원')).toBeTruthy();
    expect(screen.queryByText('쉬는거래처')).toBeNull();
  });

  it('오래 확인하지 못한 채널을 알리고 권한이 없으면 수집 문제 건수를 숨긴다', () => {
    render(<OrderInputTemplate />);

    expect(screen.getByRole('alert').textContent).toContain(
      '쿠팡 수집이 멈췄습니다. 14:10 이후'
    );
    expect(screen.queryByText(/수집 실패/)).toBeNull();
  });

  it('고른 채널만 한 번에 가져온다', async () => {
    const user = userEvent.setup();
    render(<OrderInputTemplate />);

    await user.click(
      screen.getByRole('button', { name: /선택된 항목 자동가져오기/ })
    );
    expect(
      screen.getByText('자동가져오기 할 판매처를 선택해 주세요.')
    ).toBeTruthy();

    await user.click(screen.getByLabelText('쿠팡 선택'));
    await user.click(
      screen.getByRole('button', { name: '선택된 항목 자동가져오기 (1)' })
    );
    expect(mockPull).toHaveBeenLastCalledWith(['coupang']);
  });

  it('사용 안 하는 판매처를 따로 모아 본다', async () => {
    const user = userEvent.setup();
    render(<OrderInputTemplate />);

    await user.selectOptions(
      screen.getByLabelText('판매처분류'),
      '사용 안 하는 판매처'
    );

    expect(screen.getByText('쉬는거래처')).toBeTruthy();
    expect(screen.queryByText('예시거래처')).toBeNull();
  });

  it('분류를 고르면 그 분류의 판매처만 남는다', async () => {
    const user = userEvent.setup();
    render(<OrderInputTemplate />);

    await user.selectOptions(screen.getByLabelText('판매처분류'), '예시분류');
    expect(screen.getByText('예시거래처')).toBeTruthy();
    expect(screen.queryByText('수기·사유 주문')).toBeNull();
    expect(screen.getByText('선택한 분류 합계')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('판매처분류'), '빈분류');
    expect(screen.queryByText('예시거래처')).toBeNull();
  });
});
