import type {
  LedgerQueryItem,
  LedgerSpecView,
} from '@/lib/api/domains/analytics/ledger';
import { recentQuestions } from './recent-questions';

const spec: LedgerSpecView = { shape: 'number' };
const item = (
  id: string,
  question: string,
  createdAt: string
): LedgerQueryItem => ({ id, question, spec, createdAt });

describe('recentQuestions', () => {
  it('예시 모양({ id, question, spec })으로 바꾼다', () => {
    expect(
      recentQuestions([item('q1', '올해 많이 산 고객', '2026-12-21T01:00:00Z')])
    ).toEqual([{ id: 'q1', question: '올해 많이 산 고객', spec }]);
  });

  it('같은 질문은 가장 새것(처음 나온 것) 하나만 남긴다 — 앞뒤 공백은 같은 글로 본다', () => {
    const items = [
      item('q3', '끊긴 고객 수', '2026-12-21T03:00:00Z'),
      item('q2', '올해 많이 산 고객', '2026-12-21T02:00:00Z'),
      item('q1', ' 끊긴 고객 수 ', '2026-12-21T01:00:00Z'),
    ];
    expect(recentQuestions(items).map((entry) => entry.id)).toEqual([
      'q3',
      'q2',
    ]);
  });

  it('비어 있으면 비어 있다', () => {
    expect(recentQuestions([])).toEqual([]);
  });
});
