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

export function draftToQuery(
  draft: SearchDraft,
  today: string
): Omit<ChannelVariantListQuery, 'sort' | 'limit' | 'offset'> {
  const range =
    draft.datePreset === 'all'
      ? {}
      : draft.datePreset === 'custom'
        ? {
            createdFrom: draft.createdFrom || undefined,
            createdTo: draft.createdTo || undefined,
          }
        : {
            createdFrom: daysBefore(today, PRESET_DAYS[draft.datePreset]),
            createdTo: today,
          };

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
