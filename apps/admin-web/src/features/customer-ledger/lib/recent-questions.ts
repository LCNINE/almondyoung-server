import type {
  LedgerExample,
  LedgerQueryItem,
} from '@/lib/api/domains/analytics/ledger';

/**
 * 내 질문 기록 → [최근] 목록. 예시와 같은 모양으로 바꾸고, 같은 질문(앞뒤 공백을 뺀 글)은 하나만 남긴다.
 * 서버가 새것부터 주므로 처음 나온 것이 가장 새것이다.
 */
export function recentQuestions(
  items: readonly LedgerQueryItem[]
): LedgerExample[] {
  const seen = new Set<string>();
  const result: LedgerExample[] = [];
  for (const { id, question, spec } of items) {
    const key = question.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ id, question, spec });
  }
  return result;
}
