import { createHash } from 'crypto';
import { canonicalWarehouseRequest } from '../../core/services/warehouse-operation-contract';
import { ReservationReleasePreview } from '../../inbound/kernel/inbound-reservation-release.port';

export interface ReviewedCount {
  lineId: string;
  lineRevision: number;
  baselineVersion: number;
  currentLedgerVersion: number;
  countedQuantity: number;
  currentOnHand: number;
}

/** 실사 완료가 상품마다 주문에 주는 영향 — 재고를 잃는 주문과 고정분까지 파고드는 몫 */
export type StocktakingReservationImpact = ReservationReleasePreview & { skuId: string };

/**
 * 사람이 검토한 조정안의 토큰. 센 수량·원장뿐 아니라 «어느 주문이 재고를 잃는가»도 싣는다 — 검토와 완료 사이에
 * 예약이 바뀌어 잃는 주문·수량이 달라지면 토큰이 달라져 완료가 `STOCKTAKING_PREVIEW_STALE` 로 되돌린다.
 */
export function stocktakingPreviewToken(
  sessionId: string,
  sessionRevision: number,
  lines: ReviewedCount[],
  reservationImpact: readonly StocktakingReservationImpact[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        canonicalWarehouseRequest({
          sessionId,
          sessionRevision,
          lines: [...lines].sort((a, b) => a.lineId.localeCompare(b.lineId)),
          reservationImpact: [...reservationImpact].sort((a, b) => a.skuId.localeCompare(b.skuId)),
        }),
      ),
    )
    .digest('hex');
}
