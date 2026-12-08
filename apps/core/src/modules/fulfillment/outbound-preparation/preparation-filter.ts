import type { PreparationBucket } from './outbound-preparation-classify';

// 송장을 뽑을 상자. 검색 조건은 이 분류에만 걸린다 — 확인이 필요한 상자는 조건과 상관없이 전부 보인다
export const PRINT_BUCKETS: ReadonlySet<PreparationBucket> = new Set(['ready', 'partial', 'unavailable']);

export interface PreparationFilter {
  // 한국 날짜 YYYY-MM-DD, 양끝 포함
  orderedFrom?: string;
  orderedTo?: string;
  channels?: readonly string[];
}

export interface PreparationBoxFacts {
  bucket: PreparationBucket;
  // 한국 날짜. 판매 주문이 없는 상자는 null 이고 기간과 상관없이 보인다
  orderedOn: string | null;
  // 상자에 든 주문의 판매처. 합포장이면 여럿
  channels: readonly string[];
}

// before_range: 시작일보다 오래돼 빠진 상자. 화면이 따로 세어 알린다
export type PreparationFilterMatch = 'shown' | 'hidden' | 'before_range';

export function matchPreparationFilter(filter: PreparationFilter, box: PreparationBoxFacts): PreparationFilterMatch {
  if (!PRINT_BUCKETS.has(box.bucket)) {
    return 'shown';
  }

  if (filter.channels?.length && !box.channels.some((channel) => filter.channels?.includes(channel))) {
    return 'hidden';
  }

  if (box.orderedOn === null) {
    return 'shown';
  }

  if (filter.orderedTo && box.orderedOn > filter.orderedTo) {
    return 'hidden';
  }

  if (filter.orderedFrom && box.orderedOn < filter.orderedFrom) {
    return 'before_range';
  }

  return 'shown';
}
