import { QueryClient, dehydrate, type DehydratedState } from '@tanstack/react-query';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import type { MyPermissions } from './my-permissions';

/**
 * 서버가 화면 진입을 판정하며 이미 받은 내 권한을 브라우저 쿼리 캐시에 넘길 상태(TanStack Query SSR 의 dehydrate).
 * 받은 시각을 그대로 실어 브라우저의 30초 신선도 규칙이 이어지고, 브라우저에 더 새 사본이 있으면 덮지 않는다.
 * 첫 진입에서 쓰기 버튼이 권한 조회를 기다리며 늦게 나타나지 않게 하고, 그 조회 요청 한 번을 줄인다.
 */
/**
 * 서버가 권한을 미리 넣었다는 표시. 첫 화면을 hydrate 하는 동안 이 표시가 없으면 서버 HTML 은 권한 없이 그려졌으므로,
 * 브라우저도 그 동안은 권한을 «확인 중»으로 보고 그 뒤에 받은 권한으로 다시 그린다(hydration 불일치 방지).
 */
export const MY_PERMISSIONS_SEEDED_KEY = ['my-permissions-server-seeded'] as const;

export function myPermissionsSeed(value: MyPermissions, fetchedAt: number): DehydratedState {
  const client = new QueryClient();
  client.setQueryData(authQueryKeys.myPermissions(), value, { updatedAt: fetchedAt });
  client.setQueryData(MY_PERMISSIONS_SEEDED_KEY, true, { updatedAt: fetchedAt });
  return dehydrate(client);
}
