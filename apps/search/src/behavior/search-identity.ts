import { createHash } from 'node:crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SEARCH_ID_PATTERN = /^[0-9a-f]{32}$/;

/** 익명 방문 값이 UUID 형식이면 소문자로 돌려주고, 아니면 undefined. */
export function parseVisitId(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) return undefined;
  return raw.toLowerCase();
}

/**
 * 방문 값과 정규화된 검색어로 검색 식별값을 만든다.
 * 방문 값의 길이를 앞에 붙여 두 입력의 경계가 섞이지 않게 한다.
 */
export function deriveSearchId(visitId: string, keywordNorm: string): string {
  return createHash('sha256').update(`${visitId.length}:${visitId}\n${keywordNorm}`).digest('hex').slice(0, 32);
}
