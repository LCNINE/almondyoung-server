import { QueryClient } from '@tanstack/react-query';
import type { Session } from '../auth/session';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 2, staleTime: 10_000, refetchOnWindowFocus: false },
  },
});

export function clearCacheOnLogout(session: Session, client: QueryClient) {
  return session.subscribe(() => {
    if (!session.isAuthenticated()) client.clear();
  });
}
