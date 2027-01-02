// 배정 순위 화면 문구와 미리보기 모델 — admin-web 은 컴포넌트 테스트가 안 되므로 화면이 읽는 판정은 전부 여기서 한다.
// 서버 원형: apps/core/src/modules/fulfillment/dto/allocation-tier.dto.ts

import { parseServerError } from '@/lib/api/server-error';
import type {
  AllocationTier,
  AllocationTierBlocked,
  AllocationTierLine,
  AllocationTierPreview,
  AllocationTierUnaffectedReason,
  StockGiven,
} from '@/lib/types/dto/fulfillment';

export const TIER_LABEL: Record<AllocationTier, string> = {
  priority: '우선',
  normal: '보통',
  low: '후순위',
  hold: '배정 보류',
};

/** 보통은 null — 정상 상태는 표시하지 않는다. 'mixed' 는 줄마다 순위가 갈린 것 */
export function tierBadgeText(tier: AllocationTier | 'mixed'): string | null {
  if (tier === 'normal') return null;
  return tier === 'mixed' ? '순위 섞임' : TIER_LABEL[tier];
}

// 받침 없는 «후순위»·«배정 보류» 는 «로», «우선»·«보통» 은 «으로»
const PARTICLE: Record<AllocationTier, string> = {
  priority: '으로',
  normal: '으로',
  low: '로',
  hold: '로',
};
/** 주문 번호를 모르면(재고 예약 화면에서 연 창) «이 주문» */
export function tierDialogTitle(
  orderText: string | null,
  tier: AllocationTier
): string {
  const to = `«${TIER_LABEL[tier]}»${PARTICLE[tier]}`;
  return orderText ? `주문 ${orderText} 을 ${to}` : `이 주문을 ${to}`;
}

export function confirmButtonText(tier: AllocationTier): string {
  return `${TIER_LABEL[tier]}${PARTICLE[tier]} 바꾸기`;
}

export function tierChangedText(tier: AllocationTier): string {
  return `순위를 ${TIER_LABEL[tier]}${PARTICLE[tier]} 바꿨습니다`;
}

export interface PreviewRow {
  text: string;
  qtyText: string;
  outcome: string | null;
}

const qtyOf = (line: AllocationTierLine) =>
  `${line.fromQty}개 → ${line.toQty}개`;

/**
 * core 의 gains·losses 는 «대상 주문의 줄» 이 아니라 예약이 늘고 준 «모든 줄» 이다 — 주문을 보류·후순위로 내리면
 * 받는 쪽은 다른 주문이고, 내주는 쪽이 대상 주문이다. 그래서 줄마다 그 주문이 대상인지 보고 주어를 정한다.
 */
type IsTarget = (orderNo: string) => boolean;

function gainRow(line: AllocationTierLine, isTarget: IsTarget): PreviewRow {
  const becameReady = !line.readyBefore && line.readyAfter;
  if (isTarget(line.orderNo))
    return {
      text: line.skuName,
      qtyText: qtyOf(line),
      outcome: becameReady ? '이 주문이 나갈 수 있게 됩니다' : null,
    };
  return {
    text: `주문 ${line.orderNo} · ${line.skuName}`,
    qtyText: qtyOf(line),
    outcome: becameReady ? '나갈 수 있게 됩니다' : null,
  };
}

function lossRow(line: AllocationTierLine, isTarget: IsTarget): PreviewRow {
  const outcome = line.readyBefore
    ? line.readyAfter
      ? null
      : '나갈 수 있음 → 못 나감'
    : line.readyAfter
      ? null
      : '못 나감 그대로';
  return {
    text: `${isTarget(line.orderNo) ? '이 주문' : `주문 ${line.orderNo}`} · ${line.skuName}`,
    qtyText: qtyOf(line),
    outcome,
  };
}

const UNAFFECTED: Record<AllocationTierUnaffectedReason, string> = {
  in_progress: '작업 중',
  no_draft_line: '대기 중인 상자 없음',
  handed_over: '셀메이트 출고',
};

export function previewRowsOf(preview: AllocationTierPreview): {
  gains: PreviewRow[];
  losses: PreviewRow[];
  unaffected: string[];
  /** 옮길 재고가 없다 — 순위만 바뀐다 */
  nothingMoves: boolean;
  /** 대상이 이미 그 순위다 — 서버 값 그대로 */
  nothingToChange: boolean;
} {
  const targets = new Set(preview.orderNos);
  const isTarget: IsTarget = (orderNo) => targets.has(orderNo);
  return {
    gains: preview.gains.map((line) => gainRow(line, isTarget)),
    losses: preview.losses.map((line) => lossRow(line, isTarget)),
    unaffected: preview.unaffected.map(
      (row) => `주문 ${row.orderNo} — 영향 없음 (${UNAFFECTED[row.reason]})`
    ),
    nothingMoves: preview.gains.length === 0 && preview.losses.length === 0,
    nothingToChange: preview.nothingToChange,
  };
}

export function nothingToChangeText(tier: AllocationTier): string {
  return `이미 «${TIER_LABEL[tier]}»입니다`;
}

const BLOCKED: Record<AllocationTierBlocked, string> = {
  allocation_excluded: '배정 제외를 해제한 뒤 순위를 바꿔 주세요',
  handed_over: '셀메이트로 내보내는 주문은 순위를 바꿀 수 없습니다',
  supplier_box: '입점사가 직접 보내는 주문은 순위를 바꿀 수 없습니다',
};

export function tierBlockedText(
  blocked: AllocationTierPreview['blocked']
): string | null {
  return blocked ? BLOCKED[blocked] : null;
}

const BUSY_TEXT = '잠시 뒤 다시 시도해 주세요';
const FALLBACK = '순위를 바꾸지 못했습니다. 새로고침한 뒤 다시 해 주세요';

export function tierErrorText(error: unknown): string {
  const { code, status } = parseServerError(error);
  if (code === 'ALLOCATION_TIER_PREVIEW_STALE')
    return '그 사이 재고가 바뀌었습니다. 다시 확인해 주세요';
  if (code === 'STOCK_ALLOCATION_BUSY' || code === 'DEADLOCK_RETRY')
    return BUSY_TEXT;
  if (code === 'ALLOCATION_TIER_BLOCKED')
    return '셀메이트나 입점사가 보내는 주문은 순위를 바꿀 수 없습니다';
  if (status === 404) return '취소된 주문이라 순위를 바꿀 수 없습니다';
  return FALLBACK;
}

const orderList = (orderNos: string[]) =>
  orderNos.length === 0
    ? '다른 주문'
    : orderNos.length > 3
      ? `${orderNos
          .slice(0, 3)
          .map((no) => `#${no}`)
          .join(', ')} 외 ${orderNos.length - 3}건`
      : orderNos.map((no) => `#${no}`).join(', ');

/** 순위 변경으로 이 상자가 다른 주문에 재고를 내준 기록. 순위가 바뀐 쪽은 이 주문일 수도, 받은 주문일 수도 있다 — 누가 바꿨는지 말하지 않는다 */
export function stockGivenText(given: StockGiven): string {
  const at = new Date(given.at).toLocaleString('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Seoul',
  });
  return `${at} 순위 변경으로 ${orderList(given.orderNos)}에 재고를 내줬습니다`;
}
