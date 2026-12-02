'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Can } from '@/components/auth/can';
import { useMatchingFilter } from '../contexts/filter.context';
import { FilterProvider } from '../contexts/filter.context';
import { useOrderLineGroups } from '@/lib/services/matching';
import { FilterBox } from '../components/filter-box';
import { MatchingTable } from '../components/table';
import { NameMatchButton } from '../components/name-match-button';
import { SMALL_BUTTON } from '../components/mockup-styles';
import { SkuFormDialog } from '@/features/inventory/skus/components/sku-form-dialog';
import { useCreateSku } from '@/lib/services/inventory';
import { kstToday } from '../lib/date-key';

const CATEGORY_TO_CHANNEL: Record<string, string> = {
  medusa: 'medusa',
  naver: 'naver',
  naver_smartstore: 'naver',
  coupang: 'coupang',
  '3pl': '3pl',
  phone_order: '3pl',
};

const KEYWORD_TYPE_MAP: Record<
  string,
  'productName' | 'orderNumber' | 'customerName'
> = {
  sellerProductName: 'productName',
  orderNumber: 'orderNumber',
  customerName: 'customerName',
};

const LIMIT = 50;

function MatchingContent() {
  const { appliedFilters } = useMatchingFilter();
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    setOffset(0);
  }, [appliedFilters]);

  const lineFilters = useMemo(() => {
    const keyword = appliedFilters.keyword?.trim() || undefined;
    const isOrderNumberSearch =
      appliedFilters.keywordType === 'orderNumber' && !!keyword;
    const salesChannel =
      appliedFilters.sellerCategory && appliedFilters.sellerCategory !== 'all'
        ? (CATEGORY_TO_CHANNEL[appliedFilters.sellerCategory] ??
          appliedFilters.sellerCategory)
        : undefined;

    let startDate: string | undefined;
    let endDate: string | undefined;

    if (!isOrderNumberSearch && appliedFilters.dateType === 'today') {
      const today = kstToday();
      startDate = today;
      endDate = today;
    } else if (!isOrderNumberSearch && appliedFilters.dateType === 'custom') {
      startDate = appliedFilters.startDate;
      endDate = appliedFilters.endDate;
    }

    return {
      excludeMatched: isOrderNumberSearch
        ? undefined
        : appliedFilters.excludeMatched || undefined,
      excludeShipped: isOrderNumberSearch
        ? undefined
        : appliedFilters.excludeShipped || undefined,
      salesChannel,
      startDate,
      endDate,
      keyword,
      keywordType: keyword
        ? KEYWORD_TYPE_MAP[appliedFilters.keywordType]
        : undefined,
    };
  }, [appliedFilters]);

  const serverQuery = useMemo(
    () => ({ ...lineFilters, limit: LIMIT, offset }),
    [lineFilters, offset]
  );

  const { data: response, isLoading, error } = useOrderLineGroups(serverQuery);

  const groups = response?.data ?? [];
  const groupCount = response?.total ?? '-';
  const lineCount = response?.totalLines ?? '-';
  const [skuFormOpen, setSkuFormOpen] = useState(false);

  return (
    <div>
      <FilterBox />

      <h2 className="m-0 border-b-2 border-b-[#066d9b] pb-2.5 text-sm font-bold">
        자동매칭
      </h2>

      <div className="mt-3.5 mb-3 flex flex-wrap justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-[5px]">
          <NameMatchButton />
          <span className="ml-1.5 text-xs">
            {lineFilters.excludeMatched ? '재고 연결 안 된 상품' : '상품'}{' '}
            <b className="text-[#c00]">{groupCount}개</b> · 주문 {lineCount}건
          </span>
        </div>
        <div className="flex flex-wrap gap-[5px]">
          <Can run={useCreateSku}>
            <button
              type="button"
              className={SMALL_BUTTON}
              onClick={() => setSkuFormOpen(true)}
            >
              재고 상품 등록
            </button>
          </Can>
        </div>
      </div>

      <MatchingTable
        groups={groups}
        lineFilters={lineFilters}
        isLoading={isLoading}
        error={error}
      />

      {response && response.total > LIMIT && (
        <div className="flex items-center justify-center gap-2 p-4">
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - LIMIT))}
          >
            이전
          </button>
          <span className="text-xs text-[#777]">
            {Math.floor(offset / LIMIT) + 1} /{' '}
            {Math.ceil(response.total / LIMIT)}
          </span>
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={offset + LIMIT >= response.total}
            onClick={() => setOffset(offset + LIMIT)}
          >
            다음
          </button>
        </div>
      )}

      <SkuFormDialog
        open={skuFormOpen}
        sku={null}
        onOpenChange={setSkuFormOpen}
      />
    </div>
  );
}

export default function MatchingTemplate() {
  return (
    <FilterProvider>
      <div className="bg-white p-[30px] text-[13px] text-[#333]">
        <h1 className="sr-only">1-2 자동매칭</h1>
        <MatchingContent />
      </div>
    </FilterProvider>
  );
}
