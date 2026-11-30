import { DbTx } from '../../schema/inventory.schema';

/** 창고에서 빠지는 수량 — 들어온 적이 없거나(입고 취소) 돌려보내는(회송) 물건, 실사로 모자란 물건 */
export interface StockRemoval {
  skuId: string;
  warehouseId: string;
  quantity: number;
}

export interface ReservationHolder {
  orderNo: string | null;
  quantity: number;
}

export interface ReservationReleasePreview {
  /** 이 차감으로 재고를 잃고 다시 재고를 기다리게 되는 주문 수 */
  orderCount: number;
  /** 그 주문들의 draft 줄이 잃는 수량 합 */
  quantity: number;
  /** 고정분(작업에 들어간 상자의 예약)까지 파고드는 수량. 0 보다 크면 차감이 거절된다(실사는 경고하고 진행) */
  missingQty: number;
  /** `missingQty` 가 0 보다 클 때, 작업에 들어가 재고를 놓지 못하는 주문 */
  heldBy: ReservationHolder[];
}

/**
 * 재고가 빠질 때 어느 주문이 재고를 잃는가를 미리 본다(재고 배정 설계 §6). 예약의 주인은 출고라 구현은 출고 쪽에 있다.
 *
 * 미리보기만 남았다 — 예약을 놓는 일은 이제 없다. 차감은 고정분만 지키고(`assertReservationInvariant`), 원장이 바뀌면
 * 맞추기가 순서가 가장 뒤인 draft 줄부터 놓는다. 이름은 3단계에서 정리한다.
 */
export abstract class InboundReservationRelease {
  /** 이만큼 줄면 어느 주문이 재고를 잃는가 — `allocate` 를 (나눌 재고 − 수량)으로 돌려 답한다 */
  abstract preview(removal: StockRemoval, tx: DbTx): Promise<ReservationReleasePreview>;
}
