import { subMonths } from 'date-fns';
import {
  dateKeyOf,
  dateOfKey,
  kstToday,
} from '@/features/order/matching/lib/date-key';
import type {
  CustomerReturnBucket,
  CustomerReturnKind,
  CustomerReturnListQuery,
} from '@/lib/types/dto/customer-returns';

export const RETURN_PERIODS = [
  { value: 'today', label: '오늘' },
  { value: 'week', label: '일주일' },
  { value: 'month', label: '한달' },
  { value: '3months', label: '3개월' },
  { value: 'all', label: '전체' },
] as const;

export const RETURN_BUCKETS: ReadonlyArray<{
  value: CustomerReturnBucket;
  label: string;
}> = [
  { value: 'receiving', label: '입고할 것' },
  { value: 'processed', label: '입고처리 끝남' },
  { value: 'attention', label: '확인 필요' },
  { value: 'open', label: '진행 중 전체' },
  { value: 'closed', label: '완료·취소' },
  { value: 'all', label: '상태 전체' },
];

export type ReturnPeriod = (typeof RETURN_PERIODS)[number]['value'];

export type ReturnListConditions = {
  period: ReturnPeriod;
  kind: CustomerReturnKind | '';
  bucket: CustomerReturnBucket;
  q: string;
};

export function readConditions(params: {
  get(name: string): string | null;
}): ReturnListConditions {
  const kind = params.get('kind');

  return {
    period:
      RETURN_PERIODS.find(({ value }) => value === params.get('period'))
        ?.value ?? '3months',
    kind: kind === 'return' || kind === 'exchange' ? kind : '',
    bucket:
      RETURN_BUCKETS.find(({ value }) => value === params.get('bucket'))
        ?.value ?? 'receiving',
    q: params.get('q')?.trim() ?? '',
  };
}

export function conditionParams(
  conditions: ReturnListConditions
): Record<keyof ReturnListConditions, string> {
  const { period, kind, bucket, q } = conditions;

  return {
    period: period === '3months' ? '' : period,
    kind,
    bucket: bucket === 'receiving' ? '' : bucket,
    q,
  };
}

export function periodStart(
  period: ReturnPeriod,
  today = kstToday()
): string | undefined {
  const day = dateOfKey(today);

  switch (period) {
    case 'today':
      return today;
    case 'week':
      day.setDate(day.getDate() - 7);
      return dateKeyOf(day);
    case 'month':
      return dateKeyOf(subMonths(day, 1));
    case '3months':
      return dateKeyOf(subMonths(day, 3));
    case 'all':
      return undefined;
  }
}

export function conditionQuery(
  conditions: ReturnListConditions
): CustomerReturnListQuery {
  const { period, kind, bucket, q } = conditions;
  const requestedFrom = periodStart(period);

  return {
    bucket,
    ...(kind && { kind }),
    ...(requestedFrom && { requestedFrom }),
    ...(q && { q }),
  };
}
