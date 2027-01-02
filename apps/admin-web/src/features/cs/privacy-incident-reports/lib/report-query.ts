import type { PrivacyIncidentReportListQuery } from '@/lib/api/domains/privacy-incident-reports';

export type QueryParams = Readonly<Record<string, string | undefined>>;

/** URL 값 → 목록 API 쿼리. 비어 있는 값은 싣지 않는다(쿼리 키에 undefined 가 들어가지 않게). */
export function listQueryFromParams(params: QueryParams, limit: number): PrivacyIncidentReportListQuery {
  const page = Number(params.page);
  const query: PrivacyIncidentReportListQuery = { page: Number.isInteger(page) && page > 0 ? page : 1, limit };
  const search = params.q?.trim();
  if (search) query.search = search;
  if (params.damage === 'true') query.hasDamage = true;
  return query;
}
