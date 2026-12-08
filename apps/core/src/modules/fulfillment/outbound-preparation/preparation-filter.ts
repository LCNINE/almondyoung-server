import { PREPARATION_BUCKETS, type PreparationBucket } from './outbound-preparation-classify';

// 송장을 뽑을 상자. 검색 조건은 이 분류에만 걸린다 — 확인이 필요한 상자는 조건과 상관없이 전부 보인다
export const PRINT_BUCKETS: ReadonlySet<PreparationBucket> = new Set(['ready', 'partial', 'unavailable']);

// general: 고객 주문 상자, apart: 추가 발송·교환으로 생긴 상자(별도인쇄건)
export const PREPARATION_KINDS = ['general', 'apart'] as const;
export type PreparationKind = (typeof PREPARATION_KINDS)[number];

type PrintBucket = 'ready' | 'partial' | 'unavailable';

// 송장 출력 표의 한 줄: 분류 하나, 또는 all(완전출고·부분출고·출고불가를 합친 전체 줄)
export const PREPARATION_ROWS = [...PREPARATION_BUCKETS, 'all'] as const;
export type PreparationRow = (typeof PREPARATION_ROWS)[number];

export function isRowBucket(row: PreparationRow, bucket: PreparationBucket): boolean {
  return row === bucket || (row === 'all' && PRINT_BUCKETS.has(bucket));
}

function isPrintBucket(bucket: PreparationBucket): bucket is PrintBucket {
  return PRINT_BUCKETS.has(bucket);
}

export interface PreparationFilter {
  // 한국 날짜 YYYY-MM-DD, 양끝 포함
  orderedFrom?: string;
  orderedTo?: string;
  channels?: readonly string[];
  kind?: PreparationKind;
}

export interface PreparationBoxFacts {
  bucket: PreparationBucket;
  // 한국 날짜. 판매 주문이 없는 상자는 null 이고 기간과 상관없이 보인다
  orderedOn: string | null;
  // 상자에 든 주문의 판매처. 합포장이면 여럿
  channels: readonly string[];
  kind: PreparationKind;
}

// before_range: 시작일보다 오래돼 빠진 상자. 화면이 따로 세어 알린다
export type PreparationFilterMatch = 'shown' | 'hidden' | 'before_range';

export function matchPreparationFilter(filter: PreparationFilter, box: PreparationBoxFacts): PreparationFilterMatch {
  if (!PRINT_BUCKETS.has(box.bucket)) {
    return 'shown';
  }

  if (filter.kind && box.kind !== filter.kind) {
    return 'hidden';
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

export interface PreparationTally {
  // 시작일보다 오래돼 빠진 상자
  beforeRange: number;
  // 탭마다의 장수. 고른 탭과 상관없이 센다
  kinds: Record<PreparationKind, number>;
  // 판매처별 분류 장수. 고른 판매처와 상관없이 센다
  channels: Map<string, Record<PrintBucket, number>>;
  // 보이는 상자의 주문일별 장수
  dates: Map<string, number>;
}

export function emptyPreparationTally(): PreparationTally {
  return { beforeRange: 0, kinds: { general: 0, apart: 0 }, channels: new Map(), dates: new Map() };
}

// 송장 출력 대상 상자 하나를 센다. match 는 같은 조건으로 낸 판정이다
export function tallyPreparationBox(
  tally: PreparationTally,
  filter: PreparationFilter,
  box: PreparationBoxFacts,
  match: PreparationFilterMatch,
): void {
  const bucket = box.bucket;

  if (!isPrintBucket(bucket)) {
    return;
  }

  if (match === 'before_range') {
    tally.beforeRange++;
  }

  if (matchPreparationFilter({ ...filter, kind: undefined }, box) === 'shown') {
    tally.kinds[box.kind]++;
  }

  if (matchPreparationFilter({ ...filter, channels: undefined }, box) === 'shown') {
    for (const channel of new Set(box.channels)) {
      const counts = tally.channels.get(channel) ?? { ready: 0, partial: 0, unavailable: 0 };

      counts[bucket]++;
      tally.channels.set(channel, counts);
    }
  }

  if (match === 'shown' && box.orderedOn) {
    tally.dates.set(box.orderedOn, (tally.dates.get(box.orderedOn) ?? 0) + 1);
  }
}
