'use client';

import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  privacyIncidentReportsApi,
  type PrivacyIncidentReportExportRow,
  type PrivacyIncidentReportListQuery,
} from '@/lib/api/domains/privacy-incident-reports';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

const KEY = ['ugc', 'privacy-incident-reports'] as const;

export const privacyIncidentReportQueryKeys = {
  list: (query: PrivacyIncidentReportListQuery) => [...KEY, 'list', query] as const,
  detail: (id: string) => [...KEY, 'detail', id] as const,
  imageLink: (id: string, fileId: string) => [...KEY, 'image-link', id, fileId] as const,
};

export function usePrivacyIncidentReports(query: PrivacyIncidentReportListQuery) {
  return useQuery({
    queryKey: privacyIncidentReportQueryKeys.list(query),
    queryFn: () => privacyIncidentReportsApi.list(query),
    placeholderData: keepPreviousData,
  });
}

export function usePrivacyIncidentReport(id: string) {
  return useQuery({
    queryKey: privacyIncidentReportQueryKeys.detail(id),
    queryFn: () => privacyIncidentReportsApi.detail(id),
    enabled: !!id,
  });
}

/** 캡처 열람 링크는 5분 뒤 죽는다 — 4분마다 새로 받아 화면의 이미지가 깨지지 않게 한다. */
const IMAGE_LINK_FRESH_MS = 4 * 60 * 1000;

export function usePrivacyIncidentReportImageLink(id: string, fileId: string) {
  return useQuery({
    queryKey: privacyIncidentReportQueryKeys.imageLink(id, fileId),
    queryFn: () => privacyIncidentReportsApi.imageLink(id, fileId),
    staleTime: IMAGE_LINK_FRESH_MS,
    gcTime: IMAGE_LINK_FRESH_MS,
    refetchInterval: IMAGE_LINK_FRESH_MS,
    refetchOnWindowFocus: false,
  });
}

export class MaskedReportExportError extends Error {}

/** 가린 값으로 파일을 만들지 않는다 — 접속기록을 못 남겼거나 원문을 볼 권한이 없으면 오류로 끝낸다. */
export const useExportPrivacyIncidentReports = () =>
  useMutation({
    mutationFn: async (reason: string): Promise<PrivacyIncidentReportExportRow[]> => {
      const { rows, pii } = await privacyIncidentReportsApi.exportRows(reason);
      if (pii) {
        throw new MaskedReportExportError(
          pii.reason === 'record-failed' || pii.reason === 'unavailable'
            ? '개인정보 접속기록을 남기지 못해 파일을 만들지 않았습니다. 잠시 뒤 다시 받아 주세요.'
            : '제보를 볼 권한이 없어 파일을 만들지 않았습니다.',
        );
      }
      return rows;
    },
  });
useExportPrivacyIncidentReports.permission = ['cs.privacy_report.read'] as const satisfies PermissionRequirement;
