/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCreateCsIntake } from './mutations';

const mockCreateCsIntake = jest.fn();

jest.mock('@/features/cs/order-lookup/cs-intake.client', () => ({
  createCsIntake: (...args: unknown[]) => mockCreateCsIntake(...args),
}));

it('접수를 저장하면 최근 사례의 모든 상태와 연결 건 상세를 다시 읽는다', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const recentAll = jest.fn(async () => ['old']);
  const recentClosed = jest.fn(async () => ['old']);
  const caseDetail = jest.fn(async () => ({ id: 'case-new' }));
  mockCreateCsIntake.mockResolvedValue({
    intakeId: 'case-new',
    caseId: 'case-new',
    linkId: 'link-new',
    result: 'created',
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: ['cs', 'recent-cases', 20, 'all'],
        queryFn: recentAll,
      });
      useQuery({
        queryKey: ['cs', 'recent-cases', 20, 'closed'],
        queryFn: recentClosed,
      });
      useQuery({ queryKey: ['cs', 'case', 'case-new'], queryFn: caseDetail });

      return useCreateCsIntake();
    },
    { wrapper }
  );

  await waitFor(() => {
    expect(recentAll).toHaveBeenCalledTimes(1);
    expect(recentClosed).toHaveBeenCalledTimes(1);
    expect(caseDetail).toHaveBeenCalledTimes(1);
  });

  await act(async () => {
    await result.current.mutateAsync({
      intakeId: 'case-new',
      salesOrderId: 'order-a',
      subject: '합성 상담',
      initialStatus: 'open',
      priority: 'normal',
      contactReason: 'shipping',
    });
  });

  await waitFor(() => {
    expect(recentAll).toHaveBeenCalledTimes(2);
    expect(recentClosed).toHaveBeenCalledTimes(2);
    expect(caseDetail).toHaveBeenCalledTimes(2);
  });
});
