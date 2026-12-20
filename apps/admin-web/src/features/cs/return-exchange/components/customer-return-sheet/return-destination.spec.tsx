/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { customerReturnQueryKeys } from '@/lib/services/customer-returns/query-keys';
import type { CustomerReturnView } from '@/lib/types/dto/customer-returns';
import { ReturnDestination } from './return-destination';

const mockAssign = jest.fn();

jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/lib/api/domains/customer-returns', () => ({
  customerReturnApi: {
    assignDestination: (...args: unknown[]) => mockAssign(...args),
    destinationWarehouses: () =>
      Promise.resolve([{ id: 'warehouse-1', name: '국내 창고' }]),
  },
}));

afterEach(() => {
  cleanup();
  mockAssign.mockReset();
});

it('목적지 409는 서버 문구를 보이고 반품 상세를 다시 읽는다', async () => {
  mockAssign.mockRejectedValue({
    statusCode: 409,
    response: { message: '이 반품은 이미 다른 창고로 받기로 되어 있습니다.' },
  });
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const view = {
    id: 'return-1',
    destinationWarehouseId: null,
    destinationAssignable: true,
  } as CustomerReturnView;

  render(
    <QueryClientProvider client={queryClient}>
      <ReturnDestination view={view} />
    </QueryClientProvider>
  );
  const user = userEvent.setup();

  await screen.findByRole('option', { name: '국내 창고' });
  await user.selectOptions(
    screen.getByRole('combobox', { name: '반품 받을 창고' }),
    'warehouse-1'
  );
  await user.click(screen.getByRole('button', { name: '받을 창고 지정' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '이 반품은 이미 다른 창고로 받기로 되어 있습니다.'
  );
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: customerReturnQueryKeys.all,
    })
  );
});
