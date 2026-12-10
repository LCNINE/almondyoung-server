import {
  CUSTOMER_PURCHASE_SORT_KEYS,
  type CustomerPurchaseFilter,
  type CustomerPurchaseListQuery,
  type CustomerPurchaseSortKey,
} from '@/lib/api/domains/analytics/customer-purchases';

export type QueryParams = Readonly<Record<string, string | undefined>>;

/** 화면 필터는 숫자를 직접 치지 않고 고르는 구간이다 — URL 값 → API 필터. */
export const NET_OPTIONS = [
  { value: '100000', label: '10만 원 이상' },
  { value: '500000', label: '50만 원 이상' },
  { value: '1000000', label: '100만 원 이상' },
  { value: '3000000', label: '300만 원 이상' },
] as const;

export const ORDER_COUNT_OPTIONS = [
  { value: '2', label: '2회 이상' },
  { value: '5', label: '5회 이상' },
  { value: '10', label: '10회 이상' },
] as const;

const RECENCY: Readonly<Record<string, { label: string; min: number; max?: number }>> = {
  '30': { label: '30일 이내', min: 0, max: 30 },
  '90': { label: '31~90일', min: 31, max: 90 },
  '180': { label: '91~180일', min: 91, max: 180 },
  over180: { label: '180일 넘음', min: 181 },
};
export const RECENCY_OPTIONS = Object.entries(RECENCY).map(([value, { label }]) => ({ value, label }));

const isSortKey = (value: string | undefined): value is CustomerPurchaseSortKey =>
  CUSTOMER_PURCHASE_SORT_KEYS.some((key) => key === value);

const knownNumber = (value: string | undefined, options: readonly { value: string }[]): number | undefined =>
  options.some((o) => o.value === value) ? Number(value) : undefined;

export function filterFromParams(params: QueryParams): CustomerPurchaseFilter {
  const filter: CustomerPurchaseFilter = {
    sort: isSortKey(params.sort) ? params.sort : 'netAmount',
    order: params.order === 'asc' ? 'asc' : 'desc',
  };
  const q = params.q?.trim();
  if (q) filter.q = q;
  const minNet = knownNumber(params.net, NET_OPTIONS);
  if (minNet !== undefined) filter.minNet = minNet;
  const minOrders = knownNumber(params.orders, ORDER_COUNT_OPTIONS);
  if (minOrders !== undefined) filter.minOrders = minOrders;
  const recency = params.recency === undefined ? undefined : RECENCY[params.recency];
  if (recency) {
    filter.minDaysSince = recency.min;
    if (recency.max !== undefined) filter.maxDaysSince = recency.max;
  }
  if (params.repeat === 'true' || params.repeat === 'false') filter.repeat = params.repeat === 'true';
  if (params.marketing === 'true') filter.marketingOnly = true;
  return filter;
}

export function listQueryFromParams(params: QueryParams, limit: number): CustomerPurchaseListQuery {
  const page = Number(params.page);
  return { page: Number.isInteger(page) && page > 0 ? page : 1, limit, ...filterFromParams(params) };
}
