import type {
  LedgerBin,
  LedgerGroup,
  LedgerResult,
  LedgerScalar,
  LedgerSpecView,
} from '@/lib/api/domains/analytics/ledger';
import { formatScalar } from './format';

export interface AnswerGroup {
  bin: LedgerBin;
  label: string;
  /** 막대 너비 0~1 */
  ratio: number;
  texts: string[];
}

/** 답 영역이 그릴 것. 화면은 이 모양만 보고 그린다. */
export type AnswerModel =
  | { kind: 'number'; items: { label: string; text: string }[] }
  | { kind: 'bars'; groups: AnswerGroup[] }
  | {
      kind: 'trend';
      points: { key: string; value: number }[];
      valueLabel: string;
    }
  | { kind: 'grid'; total: number };

const TREND_LABELS = {
  amount: '금액',
  customers: '고객 수',
  orders: '주문 수',
} as const;

function isGroup(entry: LedgerScalar | LedgerGroup): entry is LedgerGroup {
  return typeof entry === 'object' && entry !== null;
}

function firstValue(group: LedgerGroup): number {
  const value = group.values[0];
  return typeof value === 'number' ? Math.max(value, 0) : 0;
}

export function answerModel(
  spec: Pick<LedgerSpecView, 'shape' | 'trend'>,
  result: Pick<LedgerResult, 'measures' | 'answer' | 'total' | 'trend'>
): AnswerModel {
  if (spec.shape === 'trend') {
    return {
      kind: 'trend',
      points: result.trend.map(([key, value]) => ({ key, value })),
      valueLabel: TREND_LABELS[spec.trend?.value ?? 'amount'],
    };
  }
  if (spec.shape === 'grid') return { kind: 'grid', total: result.total };

  const entries: (LedgerScalar | LedgerGroup)[] = result.answer;
  const groups = entries.filter(isGroup);
  // 모양은 명세보다 받은 답을 따른다. 빈 답만 명세로 가른다.
  if (groups.length > 0 || (spec.shape === 'bars' && entries.length === 0)) {
    const max = Math.max(0, ...groups.map(firstValue));
    return {
      kind: 'bars',
      groups: groups.map((group) => ({
        bin: group.bin,
        label: group.label,
        ratio: max === 0 ? 0 : firstValue(group) / max,
        texts: result.measures.map((measure, i) =>
          formatScalar(group.values[i] ?? null, measure)
        ),
      })),
    };
  }
  const values = entries.filter(
    (entry): entry is LedgerScalar => !isGroup(entry)
  );
  return {
    kind: 'number',
    items: result.measures.map((measure, i) => ({
      label: measure.label,
      text: formatScalar(values[i] ?? null, measure),
    })),
  };
}
