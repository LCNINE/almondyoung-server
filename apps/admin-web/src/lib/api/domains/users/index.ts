'use client';

import { USER_SERVICE_BASE_URL } from '@/const';
import { parseMyPermissions, type MyPermissions } from '@/lib/auth/my-permissions';
import { User } from '@/lib/types';
import {
  AdminUserDetailDto,
  AdminUsersQuery,
  AdminUsersResponse,
  AdminUserRolesResponseDto,
  CreateAdminAccountDto,
  CreateAdminAccountResult,
  UpdateMyProfileDto,
} from '@/lib/types/dto/user';
import type { StaffAssignmentInput } from '@/lib/types/dto/iam';
import { client } from '../../client';

function buildQueryString(query: AdminUsersQuery): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      params.append(key, String(value));
    }
  });
  return params.toString();
}

/**
 * 클라이언트용 사용자 API
 */
export interface DailySignupsDto {
  range: { from: string; to: string };
  series: Array<{ bucket: string; count: number }>;
}

export const userApi = {
  getDailySignups: async (from: string, to: string): Promise<DailySignupsDto> => {
    const res = await client.get(
      `${USER_SERVICE_BASE_URL}/admin/users/stats/daily-signups?${new URLSearchParams({ from, to })}`
    );
    return res.data;
  },


  getMe: async (): Promise<User> => {
    const response = await client.get<User>(
      `${USER_SERVICE_BASE_URL}/users/me`
    );
    return response.data;
  },

  getMyPermissions: async (): Promise<MyPermissions> => {
    const response = await client.get<unknown>(`${USER_SERVICE_BASE_URL}/me/permissions`);
    return parseMyPermissions(response.data);
  },

  // 해당 id로 관리자 사용자 정보 조회
  getUserById: async (id: string): Promise<AdminUserDetailDto> => {
    const response = await client.get<AdminUserDetailDto>(
      `${USER_SERVICE_BASE_URL}/admin/users/${id}`
    );
    return response.data;
  },

  // 회원 조회 권한 없이 직원 이름만 — 요청자 테넌트의 지금 직원만 돌아오고, 한 번에 100명까지
  getStaffNames: async (ids: string[]): Promise<Array<{ id: string; name: string }>> => {
    const response = await client.get<Array<{ id: string; name: string }>>(
      `${USER_SERVICE_BASE_URL}/admin/staff/names?${new URLSearchParams({ ids: ids.join(',') })}`
    );
    return response.data;
  },

  // 어드민 - 전체 사용자 목록 조회
  getAdminUsers: async (
    query: AdminUsersQuery
  ): Promise<AdminUsersResponse> => {
    const qs = buildQueryString(query);
    const response = await client.get<AdminUsersResponse>(
      `${USER_SERVICE_BASE_URL}/admin/users${qs ? `?${qs}` : ''}`
    );
    return response.data;
  },

  // 어드민 - 사용자의 현재 역할 ID 목록 조회
  getUserRoles: async (userId: string): Promise<AdminUserRolesResponseDto> => {
    const response = await client.get<AdminUserRolesResponseDto>(
      `${USER_SERVICE_BASE_URL}/admin/users/${userId}/roles`
    );
    return response.data;
  },

  updateMyProfile: async (dto: UpdateMyProfileDto): Promise<void> => {
    await client.patch(`${USER_SERVICE_BASE_URL}/users/me`, dto);
  },

  changePassword: async (
    currentPassword: string,
    newPassword: string
  ): Promise<void> => {
    await client.post(`${USER_SERVICE_BASE_URL}/auth/change-password`, {
      currentPassword,
      newPassword,
    });
  },

  // 어드민 - 직원 역할만 교체(종료일 포함, 고객 역할은 그대로)
  replaceStaffRoles: async (userId: string, assignments: StaffAssignmentInput[]): Promise<void> => {
    await client.put(`${USER_SERVICE_BASE_URL}/admin/users/${userId}/staff-roles`, { assignments });
  },

  // 어드민(master 전용) - 관리자 계정 생성. 초기 비밀번호는 서버가 생성해 1회 반환한다.
  createAdminAccount: async (
    dto: CreateAdminAccountDto
  ): Promise<CreateAdminAccountResult> => {
    const response = await client.post<CreateAdminAccountResult>(
      `${USER_SERVICE_BASE_URL}/admin/auth`,
      dto
    );
    return response.data;
  },
};
