import { quickDateRange } from '@/features/order/history/utils/history-url';
import { isDateKey } from '@/features/order/matching/lib/matching-url';
import {
  DELIVERY_MESSAGE_KEYWORD_TYPES,
  DELIVERY_MESSAGE_STAGES,
  type DeliveryMessageKeywordType,
  type DeliveryMessageStage,
} from '@/lib/api/domains/orders/delivery-messages.client';
import {
  SALES_CHANNEL_SITE_OPTIONS,
  type SalesChannelSite,
} from '@/lib/api/domains/sales-channel/vocabulary';

const MAX_PERIOD_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DeliveryMessageFilter {
  from: string;
  to: string;
  salesChannel?: SalesChannelSite;
  stage: DeliveryMessageStage;
  highlightedOnly: boolean;
  keywordType: DeliveryMessageKeywordType;
  keyword: string;
}

export function salesChannelOf(
  raw: string | null
): SalesChannelSite | undefined {
  return SALES_CHANNEL_SITE_OPTIONS.find((option) => option.value === raw)
    ?.value;
}

export function stageOf(raw: string | null): DeliveryMessageStage {
  return DELIVERY_MESSAGE_STAGES.find((stage) => stage === raw) ?? 'all';
}

export function keywordTypeOf(raw: string | null): DeliveryMessageKeywordType {
  return DELIVERY_MESSAGE_KEYWORD_TYPES.find((type) => type === raw) ?? 'all';
}

export function periodError(from: string, to: string): string | null {
  if (!isDateKey(from) || !isDateKey(to)) {
    return '날짜를 모두 골라 주세요.';
  }

  if (from > to) {
    return '시작일이 종료일보다 늦습니다.';
  }

  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > MAX_PERIOD_DAYS) {
    return `한 번에 최대 ${MAX_PERIOD_DAYS}일까지 볼 수 있습니다.`;
  }

  return null;
}

export function deliveryMessageStateFromParams(
  params: { get(name: string): string | null },
  today: string
): { filter: DeliveryMessageFilter; page: number } {
  const recent = quickDateRange('week', today);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const validPeriod = periodError(from, to) === null;
  const page = Number(params.get('page'));

  return {
    filter: {
      from: validPeriod ? from : recent.dateFrom,
      to: validPeriod ? to : recent.dateTo,
      salesChannel: salesChannelOf(params.get('channel')),
      stage: stageOf(params.get('stage')),
      highlightedOnly: params.get('highlight') !== 'all',
      keywordType: keywordTypeOf(params.get('kt')),
      keyword: '',
    },
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

export function deliveryMessageParams(
  filter: DeliveryMessageFilter,
  page: number
): URLSearchParams {
  const params = new URLSearchParams({ from: filter.from, to: filter.to });

  if (filter.salesChannel) {
    params.set('channel', filter.salesChannel);
  }

  if (filter.stage !== 'all') {
    params.set('stage', filter.stage);
  }

  if (!filter.highlightedOnly) {
    params.set('highlight', 'all');
  }

  if (filter.keywordType !== 'all') {
    params.set('kt', filter.keywordType);
  }

  if (page > 1) {
    params.set('page', String(page));
  }

  return params;
}
