import { subDays } from 'date-fns';
import { toLocalDateString } from '@/lib/utils/date';
import type { OutboundPreparationSearch } from '@/lib/types/dto/fulfillment';
import {
  PREPARATION_SHIPMENT_LIMIT,
  setPreparationParams,
} from '@/features/order/history/utils/preparation-condition';
import type { PreparationView } from './preparation-model';
import {
  SALES_CHANNEL_SITE_OPTIONS,
  siteLabel,
} from '@/lib/api/domains/sales-channel/vocabulary';

export const PREPARATION_PERIODS = [
  { key: '3m', label: '3개월', days: 89 },
  { key: 'month', label: '한달', days: 29 },
  { key: 'week', label: '일주일', days: 6 },
  { key: 'today', label: '오늘', days: 0 },
  { key: 'custom', label: '임의기간', days: null },
] as const;

export type PreparationPeriod = (typeof PREPARATION_PERIODS)[number]['key'];

export const PREPARATION_CHANNELS = SALES_CHANNEL_SITE_OPTIONS;

export const channelLabel = siteLabel;

// 검색 버튼을 누르기 전 입력칸. 빈 문자열은 전체다
export interface PreparationSearchForm {
  period: PreparationPeriod;
  orderedFrom: string;
  orderedTo: string;
  channel: string;
  holder: string;
  // 받는 분 이름 일부 또는 주문번호
  keyword: string;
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
    {
      period: '3m',
      orderedFrom: '',
      orderedTo: '',
      channel: '',
      holder: '',
      keyword: '',
    },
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
  const keyword = form.keyword.trim();

  return {
    ...(form.orderedFrom && { orderedFrom: form.orderedFrom }),
    ...(form.orderedTo && { orderedTo: form.orderedTo }),
    ...(form.channel && { channels: [form.channel] }),
    ...(form.holder && { holders: [form.holder] }),
    ...(keyword && { keyword }),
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
    keyword: '',
  };
}

// 시작일보다 오래돼 빠진 상자를 알릴 때의 앞말
export function beforeRangeText(form: PreparationSearchForm): string {
  const period = PREPARATION_PERIODS.find((entry) => entry.key === form.period);

  return period && period.days !== null
    ? `${period.label}보다 오래된`
    : `${form.orderedFrom}보다 앞선`;
}

// 줄의 상자 일부만 골랐을 때만 그 상자들을 넘긴다. 다 골랐거나 안 골랐으면 줄 전체다
export function chosenSubset(
  selected: string[],
  total: number
): string[] | undefined {
  return selected.length > 0 &&
    selected.length < total &&
    selected.length <= PREPARATION_SHIPMENT_LIMIT
    ? selected
    : undefined;
}

// 표 한 줄의 상자에 든 주문만 보이는 주문내역. 분류는 서버가 이 화면과 같은 검색으로 다시 한다
export function orderHistoryHref(
  warehouseId: string,
  row: PreparationView,
  count: number,
  search: OutboundPreparationSearch,
  shipmentIds?: string[]
): string {
  const params = new URLSearchParams();
  const chosen =
    shipmentIds && shipmentIds.length > 0 ? shipmentIds : undefined;

  setPreparationParams(params, {
    warehouseId,
    row,
    count: chosen ? chosen.length : count,
    orderedFrom: search.orderedFrom,
    orderedTo: search.orderedTo,
    channels: search.channels ?? [],
    holders: search.holders ?? [],
    kind: search.kind,
    shipmentIds: chosen,
  });

  return `/order/history?${params.toString()}`;
}

// 검색어는 주소에 싣지 않고 찾은 상자를 넘긴다. 다 넘길 수 없으면 다른 주문이 섞이므로 링크를 두지 않는다
export function searchedHistoryHref(
  warehouseId: string,
  row: PreparationView,
  count: number,
  search: OutboundPreparationSearch,
  shipmentIds: string[]
): string | undefined {
  if (
    count === 0 ||
    shipmentIds.length !== count ||
    count > PREPARATION_SHIPMENT_LIMIT
  ) {
    return undefined;
  }

  return orderHistoryHref(warehouseId, row, count, search, shipmentIds);
}

// 기간을 풀어 오래된 상자까지 본다
export function withoutStart(
  form: PreparationSearchForm
): PreparationSearchForm {
  return { ...form, period: 'custom', orderedFrom: '' };
}
