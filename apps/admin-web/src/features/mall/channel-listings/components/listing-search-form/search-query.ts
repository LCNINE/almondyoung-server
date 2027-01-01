import type { ChannelVariantListQuery } from '@/lib/types/dto/products';

export type DatePreset = 'all' | 'today' | 'week' | 'month' | 'custom';

export type SearchDraft = {
  salesChannelId: string;
  linkStatus: NonNullable<ChannelVariantListQuery['linkStatus']>;
  datePreset: DatePreset;
  createdFrom: string;
  createdTo: string;
  exposure: NonNullable<ChannelVariantListQuery['exposure']>;
  soldOut: NonNullable<ChannelVariantListQuery['soldOut']>;
  inStockOnly: boolean;
  categoryId: string;
  keywordType: NonNullable<ChannelVariantListQuery['keywordType']>;
  keyword: string;
};

export function daysBefore(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);

  return date.toISOString().slice(0, 10);
}

const PRESET_DAYS: Record<Exclude<DatePreset, 'all' | 'custom'>, number> = {
  today: 0,
  week: 6,
  month: 29,
};

export function dateRange(
  preset: DatePreset,
  from: string,
  to: string,
  today: string
): { createdFrom?: string; createdTo?: string } {
  if (preset === 'all') return {};
  if (preset === 'custom')
    return { createdFrom: from || undefined, createdTo: to || undefined };

  return {
    createdFrom: daysBefore(today, PRESET_DAYS[preset]),
    createdTo: today,
  };
}

export function emptyDraft(salesChannelId: string, today: string): SearchDraft {
  return {
    salesChannelId,
    linkStatus: 'all',
    datePreset: 'all',
    createdFrom: today,
    createdTo: today,
    exposure: 'all',
    soldOut: 'all',
    inStockOnly: false,
    categoryId: '',
    keywordType: 'product_name',
    keyword: '',
  };
}

/** 채널 상품 하나만 찾는 조건 */
export function itemDraft(
  salesChannelId: string,
  channelItemId: string,
  today: string
): SearchDraft {
  return {
    ...emptyDraft(salesChannelId, today),
    keywordType: 'channel_item_id',
    keyword: channelItemId,
  };
}

export function draftToQuery(
  draft: SearchDraft,
  today: string
): Omit<ChannelVariantListQuery, 'sort' | 'limit' | 'offset'> {
  const range = dateRange(
    draft.datePreset,
    draft.createdFrom,
    draft.createdTo,
    today
  );

  return {
    salesChannelId: draft.salesChannelId,
    linkStatus: draft.linkStatus,
    exposure: draft.exposure,
    soldOut: draft.soldOut,
    inStockOnly: draft.inStockOnly || undefined,
    categoryId: draft.categoryId || undefined,
    keywordType: draft.keywordType,
    keyword: draft.keyword.trim() || undefined,
    ...range,
  };
}
