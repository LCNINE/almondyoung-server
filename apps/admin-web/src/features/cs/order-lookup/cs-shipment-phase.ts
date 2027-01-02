import {
  shipmentPhaseLabel,
  type ShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';

/**
 * CS 화면의 출고 단계 글. 서버 단계는 업로드 송장을 세지 않아 셀메이트로 나간 주문도 준비중이다.
 * 송장에 담긴 상품은 응답에 없어 전부 나갔다고 적지 않는다.
 *
 * @param unread 업로드 송장을 읽지 못한 까닭. 읽었으면 null
 */
export function csShipmentPhaseText(
  phase: ShipmentPhase | null,
  uploadedCount: number,
  unread: string | null
): string {
  if (phase !== null && phase !== 'preparing') return shipmentPhaseLabel(phase);
  if (!unread && uploadedCount > 0) {
    return `셀메이트로 나감 · 송장 ${uploadedCount}건 · 일부 상품만 나갔을 수 있음`;
  }
  if (phase === null) return '확인 불가 · 출고 상세에서 확인';

  const label = shipmentPhaseLabel(phase);
  return unread ? `${label} · 셀메이트 송장 ${unread}` : label;
}
