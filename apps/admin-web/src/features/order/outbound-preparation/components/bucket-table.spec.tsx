/** @jest-environment jsdom */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { BucketTable } from './bucket-table';
import type {
  OutboundPreparationSearch,
  OutboundPreparationSummary,
} from '@/lib/types/dto/fulfillment';

const mockLoadMore = {
  mutate: jest.fn(),
  isPending: false,
  isError: false,
  variables: 'ready',
};

jest.mock('@/lib/services/orders', () => ({
  useLoadMoreOutboundPreparation: () => mockLoadMore,
  useRunOutboundPreparation: jest.fn(),
  useSplitUnreservedMany: jest.fn(),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => children,
}));

const summary: OutboundPreparationSummary = {
  warehouseId: 'w1',
  awaitingMatchingCount: 0,
  buckets: [
    {
      bucket: 'ready',
      count: 201,
      singleCount: 201,
      multiCount: 0,
      shipments: Array.from({ length: 200 }, (_, index) => ({
        shipmentId: `s${index}`,
        orderNos: [],
        itemSummary: '',
        allocationTier: 'normal' as const,
        fulfillmentOrderIds: [],
        totalQty: 1,
        single: true,
        reason: null,
      })),
    },
  ],
};

function table(
  data = summary,
  busy = false,
  search: OutboundPreparationSearch = {}
) {
  return (
    <BucketTable
      summary={data}
      busy={busy}
      canPrepare
      selectedCount={() => 0}
      onView={jest.fn()}
      onPrepare={jest.fn()}
      onSplit={jest.fn()}
      search={search}
    />
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadMore.isPending = false;
  mockLoadMore.isError = false;
});

it('loads more only for a bucket with undisplayed shipments', () => {
  const { rerender } = render(table());

  fireEvent.click(screen.getByRole('button', { name: '더 보기' }));

  expect(mockLoadMore.mutate).toHaveBeenCalledWith('ready', {
    onSuccess: expect.any(Function),
  });

  rerender(
    table({ ...summary, buckets: [{ ...summary.buckets[0], count: 200 }] })
  );

  expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
});

it('disables another request while loading or preparing and exposes a retryable load error', () => {
  mockLoadMore.isPending = true;
  const { rerender } = render(table());

  expect(
    screen
      .getByRole('button', { name: '불러오는 중…' })
      .hasAttribute('disabled')
  ).toBe(true);

  mockLoadMore.isPending = false;
  rerender(table(summary, true));

  expect(
    screen.getByRole('button', { name: '더 보기' }).hasAttribute('disabled')
  ).toBe(true);

  mockLoadMore.isError = true;
  rerender(table());

  expect(screen.getByRole('alert').textContent).toContain('다시 시도');
  expect(
    screen.getByRole('button', { name: '더 보기' }).hasAttribute('disabled')
  ).toBe(false);
});

it('검색 중에는 미매칭 장수가 찾은 수가 아니라 전체 수라고 알린다', () => {
  const waiting = { ...summary, awaitingMatchingCount: 12 };
  const { rerender } = render(table(waiting));

  expect(screen.getByText('전 창고')).toBeTruthy();

  rerender(table(waiting, false, { keyword: '가나' }));

  expect(screen.getByText('검색과 상관없는 전 창고 전체')).toBeTruthy();
});
