import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createSession } from '../core/auth/session';
import { clearCacheOnLogout } from '../core/data/queryClient';
import {
  group,
  groupCalls,
  page,
  renderStock,
} from './__fixtures__/renderStock';

function setup() {
  const session = createSession({
    manager: {
      getAccessToken: async () => 'tok',
      getIdToken: async () => undefined,
      set: async () => {},
      clear: async () => {},
    },
    runLogin: async () => {},
    fetchIdentity: async () => ({ id: 'admin', name: '관리자' }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clearCacheOnLogout(session, queryClient);

  return { session, queryClient };
}

const never = () => new Promise(() => {});
const showTotals = () =>
  fireEvent.click(
    screen.getByRole('button', { name: '합계수량, 합계금액 보기' })
  );

it('관리자가 나가고 작업자가 들어오면 관리자가 본 합계금액이 남지 않는다', async () => {
  const { session, queryClient } = setup();
  await session.login();

  const late: ((value: unknown) => void)[] = [];
  const admin = renderStock(
    (call) => {
      if (!session.isAuthenticated()) throw new Error('로그인이 필요해요.');
      if (!call.path.includes('/by-group')) return {};
      if (call.path.includes('page=2'))
        return new Promise((resolve) => late.push(resolve));

      return page([group()], 60);
    },
    { session, queryClient }
  );
  await screen.findByText('화이트');
  showTotals();
  expect(screen.getByText(/재고금액합계.* 3,000원/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '2' }));
  await waitFor(() => expect(late).toHaveLength(1));

  await act(() => session.logout());
  admin.unmount();
  await act(async () => late[0](page([group()], 60)));

  const cached = queryClient
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.data !== undefined);
  expect(cached).toEqual([]);

  await session.login();
  const worker = renderStock(never, { session, queryClient });
  await waitFor(() => expect(groupCalls(worker.calls)).not.toHaveLength(0));
  showTotals();

  expect(screen.queryByText(/재고금액합계/)).toBeNull();
  expect(screen.queryByText('화이트')).toBeNull();
});

it('로그인한 채로 토큰을 다시 받거나 작업자를 확인할 때는 캐시를 비우지 않는다', async () => {
  const { session, queryClient } = setup();
  await session.login();
  queryClient.setQueryData(['stock'], 'kept');

  await session.getAccessToken();
  await session.identity?.();

  expect(queryClient.getQueryData(['stock'])).toBe('kept');
});
