import { client } from '@/lib/api/client';
import { UGC_SERVICE_BASE_URL } from '@/const';
import { parsePiiHeaders, type PiiMeta } from '@/lib/pii/pii-notices';

export interface PrivacyIncidentReportListQuery {
  page: number;
  limit: number;
  search?: string;
  hasDamage?: boolean;
}

export interface PrivacyIncidentReportListItem {
  id: string;
  name: string;
  phoneNumber: string;
  hasDamage: boolean;
  imageCount: number;
  /** 같은 번호의 전체 제보 수(자기 포함) */
  samePhoneCount: number;
  createdAt: string;
}

export interface PrivacyIncidentReportPage {
  data: PrivacyIncidentReportListItem[];
  total: number;
  page: number;
  limit: number;
}

export interface PrivacyIncidentReportDetail {
  id: string;
  userId: string | null;
  name: string;
  phoneNumber: string;
  damageDescription: string | null;
  consentedAt: string;
  createdAt: string;
  images: { fileId: string; sortOrder: number }[];
  samePhoneReports: { id: string; createdAt: string; hasDamage: boolean }[];
}

export interface PrivacyIncidentReportExportRow {
  id: string;
  name: string;
  phoneNumber: string;
  createdAt: string;
  damageDescription: string | null;
  imageCount: number;
}

const BASE = `${UGC_SERVICE_BASE_URL}/privacy-incident-reports/admin`;

function toParams(query: PrivacyIncidentReportListQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  return params;
}

export const privacyIncidentReportsApi = {
  list: async (query: PrivacyIncidentReportListQuery): Promise<PrivacyIncidentReportPage> => {
    const response = await client.get<PrivacyIncidentReportPage>(`${BASE}?${toParams(query).toString()}`);
    return response.data;
  },

  detail: async (id: string): Promise<PrivacyIncidentReportDetail> => {
    const response = await client.get<PrivacyIncidentReportDetail>(`${BASE}/${encodeURIComponent(id)}`);
    return response.data;
  },

  /** 5분 동안 열리는 캡처 주소. 받을 때마다 접속기록이 남는다. */
  imageLink: async (id: string, fileId: string): Promise<{ url: string; expiresAt: string }> => {
    const response = await client.get<{ url: string; expiresAt: string }>(
      `${BASE}/${encodeURIComponent(id)}/images/${encodeURIComponent(fileId)}/url`,
    );
    return response.data;
  },

  /** 전체 행. 사유는 접속기록에 남는다(서버가 5~200자를 다시 본다). */
  exportRows: async (reason: string): Promise<{ rows: PrivacyIncidentReportExportRow[]; pii: PiiMeta | null }> => {
    const response = await client.get<{ rows: PrivacyIncidentReportExportRow[] }>(`${BASE}/export`, {
      headers: { 'x-pii-export-reason': encodeURIComponent(reason) },
    });
    const pii = parsePiiHeaders((name) => {
      const value: unknown = response.headers[name];
      return typeof value === 'string' ? value : undefined;
    });
    return { rows: response.data.rows, pii };
  },
};
