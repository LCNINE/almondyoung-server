'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { kstToday } from '@/features/statistics/as-of';
import { useActiveChannels, useCategoryTree } from '@/lib/services/products';
import type {
  CategoryDto,
  ChannelVariantListQuery,
} from '@/lib/types/dto/products';
import {
  draftToQuery,
  emptyDraft,
  type DatePreset,
  type SearchDraft,
} from './search-query';

const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'today', label: '오늘' },
  { value: 'week', label: '일주일' },
  { value: 'month', label: '한달' },
  { value: 'custom', label: '임의기간' },
];

const KEYWORD_TYPES: { value: SearchDraft['keywordType']; label: string }[] = [
  { value: 'product_name', label: '상품명' },
  { value: 'sku', label: 'SKU' },
  { value: 'channel_item_id', label: '채널 상품 ID' },
  { value: 'channel_item_name', label: '채널 상품명' },
  { value: 'variant_id', label: 'Variant ID' },
];

type SearchQuery = Omit<ChannelVariantListQuery, 'sort' | 'limit' | 'offset'>;

type Props = {
  onSearch: (query: SearchQuery) => void;
  /** 처음 채워 둘 조건. 바꾸려면 `key` 도 함께 바꾼다 */
  initialDraft?: SearchDraft;
};

function flattenCategories(
  nodes: CategoryDto[],
  depth = 0
): { id: string; label: string }[] {
  return nodes.flatMap((node) => [
    { id: node.id, label: `${'  '.repeat(depth)}${node.name}` },
    ...flattenCategories(node.children ?? [], depth + 1),
  ]);
}

export function ListingSearchForm({ onSearch, initialDraft }: Props) {
  const today = kstToday();
  const channelsQuery = useActiveChannels();
  const categoryTree = useCategoryTree();
  const channels = channelsQuery.data ?? [];
  const categories = useMemo(
    () => flattenCategories(categoryTree.data?.categories ?? []),
    [categoryTree.data]
  );
  const [draft, setDraft] = useState<SearchDraft>(
    () => initialDraft ?? emptyDraft('', today)
  );

  useEffect(() => {
    const first = channels[0];
    if (draft.salesChannelId || !first) return;

    const initial = emptyDraft(first.id, today);
    setDraft(initial);
    onSearch(draftToQuery(initial, today));
  }, [channels, draft.salesChannelId, onSearch, today]);

  const set = <K extends keyof SearchDraft>(key: K, value: SearchDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const submit = () => {
    if (!draft.salesChannelId) return;
    onSearch(draftToQuery(draft, today));
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="text-[12px]"
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">판매 채널</th>
            <td>
              <select
                className={LIST_INPUT}
                aria-label="판매 채널"
                value={draft.salesChannelId}
                onChange={(e) => set('salesChannelId', e.target.value)}
              >
                {channels.length === 0 && <option value="">채널 없음</option>}
                {channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    {channel.name}
                  </option>
                ))}
              </select>
            </td>
            <th scope="row">연결 상태</th>
            <td>
              <select
                className={LIST_INPUT}
                aria-label="연결 상태"
                value={draft.linkStatus}
                onChange={(e) =>
                  set('linkStatus', e.target.value as SearchDraft['linkStatus'])
                }
              >
                <option value="all">전체</option>
                <option value="linked">채널에 연결됨</option>
                <option value="unlinked">연결 안 됨</option>
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">상품등록 일자</th>
            <td>
              <div className="flex flex-wrap items-center gap-2.5">
                {DATE_PRESETS.map((preset) => (
                  <label key={preset.value} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="channel-listing-date"
                      checked={draft.datePreset === preset.value}
                      onChange={() => set('datePreset', preset.value)}
                    />
                    {preset.label}
                  </label>
                ))}
                <input
                  type="date"
                  className={LIST_INPUT}
                  aria-label="상품등록 시작일"
                  value={draft.createdFrom}
                  disabled={draft.datePreset !== 'custom'}
                  onChange={(e) => set('createdFrom', e.target.value)}
                />
                ~
                <input
                  type="date"
                  className={LIST_INPUT}
                  aria-label="상품등록 종료일"
                  value={draft.createdTo}
                  disabled={draft.datePreset !== 'custom'}
                  onChange={(e) => set('createdTo', e.target.value)}
                />
              </div>
            </td>
            <th scope="row">노출 상태</th>
            <td>
              <select
                className={LIST_INPUT}
                aria-label="노출 상태"
                value={draft.exposure}
                onChange={(e) =>
                  set('exposure', e.target.value as SearchDraft['exposure'])
                }
              >
                <option value="all">전체</option>
                <option value="active">노출 중</option>
                <option value="inactive">노출 중지</option>
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">품절 여부</th>
            <td>
              <select
                className={LIST_INPUT}
                aria-label="품절 여부"
                value={draft.soldOut}
                onChange={(e) =>
                  set('soldOut', e.target.value as SearchDraft['soldOut'])
                }
              >
                <option value="all">전체</option>
                <option value="sold_out">품절</option>
                <option value="selling">판매 중</option>
              </select>
            </td>
            <th scope="row">재고 여부</th>
            <td>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={draft.inStockOnly}
                  onChange={(e) => set('inStockOnly', e.target.checked)}
                />
                재고가 1 이상인 상품만
              </label>
            </td>
          </tr>
          <tr>
            <th scope="row">상품분류</th>
            <td colSpan={3}>
              <select
                className={`${LIST_INPUT} w-[420px]`}
                aria-label="상품분류"
                value={draft.categoryId}
                onChange={(e) => set('categoryId', e.target.value)}
              >
                <option value="">전체</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">키워드 검색</th>
            <td colSpan={3}>
              <div className="flex gap-1.5">
                <select
                  className={LIST_INPUT}
                  aria-label="키워드 종류"
                  value={draft.keywordType}
                  onChange={(e) =>
                    set(
                      'keywordType',
                      e.target.value as SearchDraft['keywordType']
                    )
                  }
                >
                  {KEYWORD_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>
                      {type.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  className={`${LIST_INPUT} w-[300px]`}
                  aria-label="검색어"
                  value={draft.keyword}
                  onChange={(e) => set('keyword', e.target.value)}
                />
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <div className="my-3.5 flex justify-center">
        <button
          type="submit"
          className={`${LIST_BUTTON_PRIMARY} px-6`}
          disabled={!draft.salesChannelId}
        >
          검색
        </button>
      </div>
    </form>
  );
}
