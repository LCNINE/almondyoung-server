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
  CsOrderSearch: ({ rightContent }: { rightContent?: React.ReactNode }) => (
    <div data-testid="cs-unified-layout">
      모의 주문 검색
      {rightContent}
    </div>
  ),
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

it('검색과 선택 주문은 한 검색 상태 아래에서 위아래로 이어진다', () => {
  mockGet.mockResolvedValue({ data: [] });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <CSManagementClient />
    </QueryClientProvider>
  );

  const workbench = screen.getByTestId('cs-unified-layout');
  expect(workbench.textContent).toContain('모의 주문 검색');
  expect(workbench.textContent).toContain('모의 주문 상세');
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
      {
        id: 'case-3',
        status: 'open',
        subject: '합성 상담 3',
        createdAt: '2026-12-17T00:00:00Z',
        contactReason: 'future_reason',
      },
      {
        id: 'case-4',
        status: 'open',
        subject: '합성 상담 4',
        createdAt: '2026-12-17T00:00:00Z',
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

  expect(await screen.findAllByText('문의 사유: 사유 없음')).toHaveLength(2);
  expect(screen.getByText('문의 사유: 받은 상품 문제')).toBeTruthy();
  expect(screen.getByText('문의 사유: 알 수 없는 사유')).toBeTruthy();
});
