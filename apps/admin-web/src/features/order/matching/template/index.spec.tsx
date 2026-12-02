/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MatchingTemplate from './index';
import { useOrderLineGroups } from '@/lib/services/matching';

let mockExcludeMatched = true;
let mockDateType: 'today' | 'custom' = 'custom';

jest.mock('@/lib/services/matching', () => ({
  useOrderLineGroups: jest.fn(() => ({
    data: { data: [], total: 125, totalLines: 310 },
    isLoading: false,
    error: null,
  })),
}));
jest.mock('../contexts/filter.context', () => ({
  FilterProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useMatchingFilter: () => ({
    appliedFilters: {
      excludeMatched: mockExcludeMatched,
      excludeShipped: true,
      dateType: mockDateType,
    },
  }),
}));
jest.mock('../components/filter-box', () => ({ FilterBox: () => null }));
jest.mock('../components/table', () => ({ MatchingTable: () => null }));
jest.mock('../components/name-match-button', () => ({
  NameMatchButton: () => null,
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/lib/services/inventory', () => ({ useCreateSku: jest.fn() }));
jest.mock('@/features/inventory/skus/components/sku-form-dialog', () => ({
  SkuFormDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="재고 상품 등록" /> : null,
}));

it.each([true, false])(
  'uses the server group total and the appropriate label when excludeMatched=%s',
  (excludeMatched) => {
    mockExcludeMatched = excludeMatched;
    render(<MatchingTemplate />);

    expect(screen.getByText('125개').parentElement?.textContent).toBe(
      `${excludeMatched ? '재고 연결 안 된 상품' : '상품'} 125개 · 주문 310건`
    );
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(useOrderLineGroups).toHaveBeenLastCalledWith(
      expect.objectContaining({ excludeShipped: true, limit: 50, offset: 0 })
    );
  }
);

it('«오늘»은 한국 오전 9시 전에도 한국 날짜로 묻는다', () => {
  jest.useFakeTimers({ now: new Date('2026-03-01T15:30:00.000Z') });
  mockDateType = 'today';
  try {
    render(<MatchingTemplate />);

    expect(useOrderLineGroups).toHaveBeenLastCalledWith(
      expect.objectContaining({
        startDate: '2026-03-02',
        endDate: '2026-03-02',
      })
    );
  } finally {
    mockDateType = 'custom';
    jest.useRealTimers();
  }
});

it('재고 상품 등록 버튼은 재고 상품 등록 창을 연다', async () => {
  render(<MatchingTemplate />);

  expect(screen.queryByRole('dialog', { name: '재고 상품 등록' })).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '재고 상품 등록' }));

  expect(screen.getByRole('dialog', { name: '재고 상품 등록' })).toBeTruthy();
});
