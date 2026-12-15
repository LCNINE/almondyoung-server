/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { refreshCsIntakeOrder } from './cs-intake-refresh';

it('실제 React Query refetch가 실패하면 연결 목록 확인을 성공으로 취급하지 않는다', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () =>
      useQuery({
        queryKey: ['r36-refresh-failure'],
        queryFn: async (): Promise<{ businessTimeline: [] }> => {
          throw new Error('timeline unavailable');
        },
        enabled: false,
      }),
    { wrapper }
  );

  await expect(refreshCsIntakeOrder(result.current.refetch)).rejects.toThrow(
    'timeline unavailable'
  );
});

it('응답에 연결 목록이 없으면 확인 완료로 취급하지 않는다', async () => {
  const refetch = jest.fn().mockResolvedValue({ data: {} });

  await expect(refreshCsIntakeOrder(refetch)).rejects.toThrow(
    '연결된 CS 건 정보를 확인할 수 없습니다.'
  );
  expect(refetch).toHaveBeenCalledWith({ throwOnError: true });
});
