/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CSManagementClient from './cs-management.client';

const mockGet = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: () => '/cs/management',
}));
jest.mock('@/features/cs/order-lookup', () => ({
  __esModule: true,
  default: ({ rightRail }: { rightRail: React.ReactNode }) => (
    <div>모의 주문 상세{rightRail}</div>
  ),
  CsOrderSearch: () => <div>모의 주문 검색</div>,
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/lib/api/client', () => ({
  client: { get: (...args: unknown[]) => mockGet(...args) },
}));

it('처리상태를 고르면 최근 CS 사례를 서버에서 다시 조회한다', async () => {
  mockGet.mockResolvedValue({ data: [] });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <CSManagementClient />
    </QueryClientProvider>
  );

  expect(screen.getByText(/최근 20건 이내입니다/)).not.toBeNull();
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('/cs-cases?limit=20')
    )
  );

  fireEvent.change(screen.getByRole('combobox', { name: 'CS 처리상태' }), {
    target: { value: 'unresolved' },
  });

  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('/cs-cases?limit=20&state=unresolved')
    )
  );
});

it('최근 CS 건의 문의 사유를 보이고 옛 건은 사유 없음으로 보인다', async () => {
  mockGet.mockResolvedValue({
    data: [
      {
        id: 'case-1',
        status: 'open',
        subject: '합성 상담 1',
        createdAt: '2026-12-17T00:00:00Z',
        contactReason: null,
      },
      {
        id: 'case-2',
        status: 'open',
        subject: '합성 상담 2',
        createdAt: '2026-12-17T00:00:00Z',
        contactReason: 'received_item_issue',
      },
    ],
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <CSManagementClient />
    </QueryClientProvider>
  );

  expect(await screen.findByText('문의 사유: 사유 없음')).toBeTruthy();
  expect(screen.getByText('문의 사유: 받은 상품 문제')).toBeTruthy();
});
