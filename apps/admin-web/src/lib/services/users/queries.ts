import { userApi } from '@/lib/api/domains/users';
import { AdminUsersQuery } from '@/lib/types/dto/user';
import {
  keepPreviousData,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { usersQueryKeys } from './query-keys';

export const useAdminUserCount = (options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: usersQueryKeys.count(),
    queryFn: async () => {
      const res = await userApi.getAdminUsers({ limit: 1, audience: 'staff' });
      return res.total;
    },
    staleTime: 60 * 1000,
  });
};

export const useDailySignups = (from: string, to: string, options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: usersQueryKeys.dailySignups(from, to),
    queryFn: () => userApi.getDailySignups(from, to),
    staleTime: 60 * 1000,
  });
};

export const useAllUserCount = () => {
  return useQuery({
    queryKey: usersQueryKeys.allCount(),
    queryFn: async () => {
      const res = await userApi.getAdminUsers({ limit: 1 });
      return res.total;
    },
    staleTime: 60 * 1000,
  });
};

/** 직원 후보 목록을 한 번에 받는 상한 — 서버 limit 의 최댓값과 같다. */
export const STAFF_CANDIDATE_LIMIT = 1000;

export const useAdminUsers = (
  query: AdminUsersQuery,
  { enabled = true }: { enabled?: boolean } = {}
) => {
  return useQuery({
    queryKey: usersQueryKeys.list(query),
    queryFn: () => userApi.getAdminUsers(query),
    staleTime: 30 * 1000, // 30초
    placeholderData: keepPreviousData,
    enabled,
  });
};

export const useAdminUser = (id: string) => {
  return useSuspenseQuery({
    queryKey: usersQueryKeys.user(id),
    queryFn: () => userApi.getUserById(id),
    staleTime: 30 * 1000,
  });
};

export const useOptionalAdminUser = (id: string | null | undefined) => {
  return useQuery({
    queryKey: usersQueryKeys.user(id ?? ''),
    queryFn: () => userApi.getUserById(id!),
    staleTime: 30 * 1000,
    enabled: !!id,
  });
};

export const useUserRoles = (userId: string) => {
  return useSuspenseQuery({
    queryKey: usersQueryKeys.userRolesById(userId),
    queryFn: () => userApi.getUserRoles(userId),
    staleTime: 30 * 1000,
  });
};

/** 직원 id → 이름. 모르는 id 는 맵에 없다 */
export const useStaffNames = (ids: string[], { enabled = true }: { enabled?: boolean } = {}) => {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));

  return useQuery({
    queryKey: usersQueryKeys.staffNames(uniqueIds),
    queryFn: async () => {
      const chunks: string[][] = [];

      for (let i = 0; i < uniqueIds.length; i += 100) {
        chunks.push(uniqueIds.slice(i, i + 100));
      }

      const results = await Promise.all(chunks.map((chunk) => userApi.getStaffNames(chunk)));

      return new Map(results.flat().map((staff) => [staff.id, staff.name]));
    },
    enabled: enabled && uniqueIds.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
};

/**
 * 사용자 ID 목록으로 배치 조회 (작성자명 lookup용)
 */
export const useAdminUsersByIds = (
  ids: string[],
  options: { enabled?: boolean; retry?: boolean } = {}
) => {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  return useQuery({
    queryKey: usersQueryKeys.batch(uniqueIds),
    queryFn: () =>
      userApi.getAdminUsers({
        ids: uniqueIds.join(','),
        limit: uniqueIds.length,
      }),
    enabled: uniqueIds.length > 0 && (options.enabled ?? true),
    staleTime: 60 * 1000,
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });
};
