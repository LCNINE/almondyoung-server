import { subDays } from 'date-fns';
import { toLocalDateString } from '@/lib/utils/date';
import type { OutboundPreparationSearch } from '@/lib/types/dto/fulfillment';

export const PREPARATION_PERIODS = [
  { key: '3m', label: '3개월', days: 89 },
  { key: 'month', label: '한달', days: 29 },
  { key: 'week', label: '일주일', days: 6 },
  { key: 'today', label: '오늘', days: 0 },
  { key: 'custom', label: '임의기간', days: null },
] as const;

export type PreparationPeriod = (typeof PREPARATION_PERIODS)[number]['key'];

export const PREPARATION_CHANNELS = [
  { value: 'medusa', label: '자사몰' },
  { value: 'naver', label: '네이버 스마트스토어' },
  { value: 'coupang', label: '쿠팡' },
  { value: '3pl', label: '수기·기타' },
] as const;

export function channelLabel(channel: string): string {
  return (
    PREPARATION_CHANNELS.find((entry) => entry.value === channel)?.label ??
    channel
  );
}

// 검색 버튼을 누르기 전 입력칸. 빈 문자열은 전체다
export interface PreparationSearchForm {
  period: PreparationPeriod;
  orderedFrom: string;
  orderedTo: string;
  channel: string;
  holder: string;
}

export function withPeriod(
  form: PreparationSearchForm,
  period: PreparationPeriod,
  now: Date = new Date()
): PreparationSearchForm {
  const days = PREPARATION_PERIODS.find((entry) => entry.key === period)?.days;

  if (days === null || days === undefined) {
    return { ...form, period };
  }

  return {
    ...form,
    period,
    orderedFrom: toLocalDateString(subDays(now, days)),
    orderedTo: toLocalDateString(now),
  };
}

// 이 화면은 할 일 목록이라 묵은 상자가 조용히 빠지지 않게 넓게 연다
export function defaultSearchForm(
  now: Date = new Date()
): PreparationSearchForm {
  return withPeriod(
    { period: '3m', orderedFrom: '', orderedTo: '', channel: '', holder: '' },
    '3m',
    now
  );
}

export function searchProblem(form: PreparationSearchForm): string | null {
  if (form.orderedFrom && form.orderedTo && form.orderedFrom > form.orderedTo) {
    return '시작일이 종료일보다 늦습니다.';
  }

  return null;
}

export function toPreparationSearch(
  form: PreparationSearchForm
): OutboundPreparationSearch {
  return {
    ...(form.orderedFrom && { orderedFrom: form.orderedFrom }),
    ...(form.orderedTo && { orderedTo: form.orderedTo }),
    ...(form.channel && { channels: [form.channel] }),
    ...(form.holder && { holders: [form.holder] }),
  };
}

// 다른 조건은 그대로 두고 주문일 하루만 본다(일자별 현황에서 날짜를 눌렀을 때)
export function onlyDay(
  form: PreparationSearchForm,
  date: string
): PreparationSearchForm {
  return { ...form, period: 'custom', orderedFrom: date, orderedTo: date };
}

// 모든 검색 조건을 푼다. 넘어온 상자가 조건에 가려 안 보일 때 쓴다
export function openSearch(form: PreparationSearchForm): PreparationSearchForm {
  return {
    ...form,
    period: 'custom',
    orderedFrom: '',
    orderedTo: '',
    channel: '',
    holder: '',
  };
}

// 시작일보다 오래돼 빠진 상자를 알릴 때의 앞말
export function beforeRangeText(form: PreparationSearchForm): string {
  const period = PREPARATION_PERIODS.find((entry) => entry.key === form.period);

  return period && period.days !== null
    ? `${period.label}보다 오래된`
    : `${form.orderedFrom}보다 앞선`;
}

// 시작일을 푼 검색을 주문내역으로 옮길 때의 시작일. 주문내역은 기간 양끝이 있어야 그 기간으로 연다
const OPEN_START = '2000-01-01';

// 같은 주문일자·판매처로 연 주문내역 목록. 주문내역은 상자 분류(완전출고 등)로 거르지 못한다.
// 구분은 전체로 연다 — 기본값(주문 미확정)은 확정된 주문을 빼서 송장을 기다리는 주문이 빠진다
export function orderHistoryHref(
  search: OutboundPreparationSearch,
  today: Date = new Date()
): string {
  const params = new URLSearchParams({
    from: search.orderedFrom ?? OPEN_START,
    to: search.orderedTo ?? toLocalDateString(today),
    type: 'all',
  });

  if (search.channels?.length) {
    params.set('channels', search.channels.join(','));
  }

  return `/order/history?${params.toString()}`;
}

// 기간을 풀어 오래된 상자까지 본다
export function withoutStart(
  form: PreparationSearchForm
): PreparationSearchForm {
  return { ...form, period: 'custom', orderedFrom: '' };
}
