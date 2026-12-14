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
