import { DbTx } from '../../schema/inventory.schema';

/** (창고, SKU) 한 칸. 출고 쪽 타입을 물지 않으려고 여기서 따로 선언한다 */
export interface StockKeyRef {
  warehouseId: string;
  skuId: string;
}

/**
 * 원장이 바뀔 때 재고 배정(출고 쪽 «맞추기»)을 부르는 포트.
 * 예약 행의 주인은 출고라 구현은 출고 쪽에 있고, 재고 모듈은 이 선언만 안다(`InboundReservationRelease` 와 같은 꼴).
 */
export abstract class StockAllocationPort {
  /** (SKU, 창고) 잠금을 잡기 전에 — 그 변화로 배정이 바뀔 상자를 먼저 잠근다 */
  abstract lockBoxes(changes: readonly (StockKeyRef & { delta: number })[], tx: DbTx): Promise<void>;

  /** 작업에 들어간 상자가 쥔 확정 예약 합 */
  abstract pinnedQty(key: StockKeyRef, tx: DbTx): Promise<number>;

  /**
   * 원장이 바뀐 키를 맞춘다. 판매 가능 수량은 부르는 쪽이 곧 다시 계산한다.
   * `keys` 의 (SKU, 창고) 잠금을 쥔 채 부른다 — 쥐지 않으면 던진다(바꿀 것이 없을 때 잠그지 않고 끝내려고 그 약속을 믿는다).
   */
  abstract settleAfterLedger(keys: readonly StockKeyRef[], eventId: string, tx: DbTx): Promise<void>;
}

/**
 * Nest 밖(스크립트)에서 원장만 쓸 때. 맞추기는 스크립트가 끝에서 따로 부른다.
 *
 * ⚠️ 차감을 하는 스크립트는 이 포트를 쓰지 않는다 — `pinnedQty` 가 0 이라 원장의 고정분 가드(작업에 들어간 상자가 쥔 재고 밑으로
 * 내리지 못하게 하는 검사)가 꺼진다. 지금 쓰는 곳은 같은 창고 안 이동(`move-stock-to-shelf`)과 QA 시드뿐이다.
 */
export class DeferredStockAllocation extends StockAllocationPort {
  async lockBoxes(): Promise<void> {}

  pinnedQty(): Promise<number> {
    return Promise.resolve(0);
  }

  async settleAfterLedger(): Promise<void> {}
}
