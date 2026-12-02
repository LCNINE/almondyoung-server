'use client';

import { useEffect, useState } from 'react';
import {
  useVariantRowsByMaster,
  useVariantsBatch,
} from '@/lib/services/products';

/** 상품검색 창이 한 번에 받는 건수 */
export const SEARCH_LIMIT = 20;
/** 미리보기에 다 담기지 않은 옵션을 펼칠 때 받는 건수 */
const ALL_OPTIONS_LIMIT = 100;

export type OptionChoice = {
  variantId: string;
  name: string;
  price: number | null;
  status: string;
};

/** 상품 하나의 옵션 전부. 쪽을 넘겨 받는다 */
export function useAllOptions({
  masterId,
  variantCount,
  previews,
}: {
  masterId: string;
  /** 응답 전에 쓰는 요약의 옵션 수. 응답이 오면 그 total 을 따른다. */
  variantCount: number;
  previews: OptionChoice[];
}) {
  const [page, setPage] = useState(1);
  const variants = useVariantRowsByMaster(masterId, {
    page,
    limit: ALL_OPTIONS_LIMIT,
  });
  const rows = variants.data?.data ?? [];
  const known = new Map(previews.map((p) => [p.variantId, p]));
  // 이 목록은 수동 이름만 준다. 이름이 비고 미리보기에도 없는 옵션만 옵션값 표시명을 따로 받는다.
  const unnamedIds = rows
    .filter((v) => !v.variantName && !known.has(v.id))
    .map((v) => v.id);
  const labels = useVariantsBatch(unnamedIds);
  const needsLabels = unnamedIds.length > 0;
  // 다음 페이지를 받는 동안에도 마지막으로 받은 total 을 쓴다. 요약 수는 첫 응답 전에만 쓴다.
  const apiTotal = variants.data?.total;
  const [lastTotal, setLastTotal] = useState<number>();
  useEffect(() => {
    if (apiTotal !== undefined) setLastTotal(apiTotal);
  }, [apiTotal]);
  const total = apiTotal ?? lastTotal ?? variantCount;

  // 펼친 사이 옵션이 줄면 지금 페이지가 범위를 벗어날 수 있다. 응답으로 확인했을 때만 되돌린다.
  useEffect(() => {
    if (apiTotal === undefined) return;
    const lastPage = Math.max(1, Math.ceil(apiTotal / ALL_OPTIONS_LIMIT));
    if (page > lastPage) setPage(lastPage);
  }, [apiTotal, page]);

  const options: OptionChoice[] = rows.map((v) => {
    const preview = known.get(v.id);
    return {
      variantId: v.id,
      name:
        preview?.name ||
        v.variantName ||
        labels.data?.get(v.id)?.optionLabel ||
        '',
      // 이 목록의 price 는 가격이 없을 때도 0 이라 미리보기 가격을 먼저 쓰고, 0 은 가격 없음으로 둔다.
      price: preview
        ? preview.price
        : typeof v.price === 'number' && v.price > 0
          ? v.price
          : null,
      status: v.status ?? 'active',
    };
  });
  const from = (page - 1) * ALL_OPTIONS_LIMIT + 1;
  const to = Math.min(page * ALL_OPTIONS_LIMIT, total);

  return {
    options,
    total,
    from,
    to,
    page,
    setPage,
    needsLabels,
    variants,
    labels,
  };
}
