// 어느 줄에 순위 메뉴를 두는가 — 화면마다 대상(출고주문)과 조건이 다르다. 화면은 이 판정만 읽는다.
import type { BoardStageKey } from '@/lib/api/domains/orders/order-progress.shape';
import type {
  PreparationBucket,
  PreparationShipmentDto,
  ShipmentAdminSummary,
} from '@/lib/types/dto/fulfillment';
import type { ReservationDto } from '@/lib/types/dto/inventory';

export type TierMenuPlacement =
  | { kind: 'menu'; fulfillmentOrderId: string }
  /** 합포장 상자 — 어느 주문을 바꿀지 이 줄로는 정할 수 없다 */
  | { kind: 'per_order' }
  | { kind: 'none' };

const NONE: TierMenuPlacement = { kind: 'none' };

/**
 * 출고 준비 목록은 창고 상자(입점사 상자는 목록에 없다) 가운데 draft·planned 만 싣는다.
 * «이어서 처리» 는 planned(출고 지시됨) 상자라 순위를 바꿔도 예약이 움직이지 않는다 — 메뉴를 두지 않는다.
 * 옛 core 응답(배포 창)엔 `fulfillmentOrderIds` 가 없다 — 메뉴만 빼고 목록은 그린다.
 */
export function preparationTierMenu(
  bucket: PreparationBucket,
  shipment: Partial<Pick<PreparationShipmentDto, 'fulfillmentOrderIds'>>
): TierMenuPlacement {
  if (bucket === 'resume') return NONE;
  const [only, ...rest] = shipment.fulfillmentOrderIds ?? [];
  if (!only) return NONE;
  return rest.length > 0
    ? { kind: 'per_order' }
    : { kind: 'menu', fulfillmentOrderId: only };
}

/** 주문 조회의 상자는 한 출고주문의 상자들이다 — 합포장 상자여도 대상은 그 출고주문이다 */
export function lookupTierMenu(
  shipment: Pick<ShipmentAdminSummary, 'status' | 'supplierId'>,
  fulfillmentOrderId: string
): TierMenuPlacement {
  return shipment.status === 'draft' && shipment.supplierId === null
    ? { kind: 'menu', fulfillmentOrderId }
    : NONE;
}

/** 정체 보드는 «예약» 단계 줄에만 조치로 둔다. 다른 단계는 펼친 상세(주문 조회와 같은 상자 목록)에서 바꾼다 */
export function boardTierMenu(
  stage: BoardStageKey,
  item: { fulfillmentOrderId: string | null }
): TierMenuPlacement {
  return stage === 'reserve' && item.fulfillmentOrderId
    ? { kind: 'menu', fulfillmentOrderId: item.fulfillmentOrderId }
    : NONE;
}

/** 확정된 상자 줄 예약이면 그 출고주문. 풀린 예약·다른 대상 예약은 바꿀 주문이 없다 */
export function reservationTierTarget(
  row: Pick<ReservationDto, 'status' | 'fulfillmentOrderId'>
): string | null {
  return row.status === 'confirmed' ? row.fulfillmentOrderId : null;
}
