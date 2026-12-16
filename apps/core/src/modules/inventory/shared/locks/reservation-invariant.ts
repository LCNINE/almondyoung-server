import { ConflictException } from '@nestjs/common';
import { DbTx } from '../../schema/inventory.schema';
import { readWarehouseAvailability, violatesAvailability } from '../availability/warehouse-availability';
import { StockAllocationPort } from '../ports/stock-allocation.port';

/**
 * 재고를 줄일 때 지키는 불변식 (재고 배정 설계 §6).
 *
 * 지키는 것은 **고정분**(작업에 들어간 상자가 쥔 확정 예약)뿐이다. 그 위의 draft 줄 예약은 막지 않는다 —
 * 차감 뒤 원장이 바뀌면 맞추기(`StockAllocationPort.settleAfterLedger`)가 순서가 가장 뒤인 줄부터 놓는다.
 * 고정분은 출고 쪽이 정의하므로 포트로 묻는다.
 */

/** 차감 뒤 창고 ON_HAND 합이 지켜야 할 몫(고정분)보다 적어지면 true. */
export function violatesReservationInvariant(onHandSum: number, protectedSum: number, removingQty: number): boolean {
  return violatesAvailability(onHandSum, protectedSum, removingQty);
}

/**
 * 차감 뒤 실물이 **고정분**보다 적어지면 409. 그 위의 draft 예약은 맞추기가 순서 뒤부터 놓는다.
 * (SKU, 창고) 잠금을 잡은 뒤 부른다 — 그 잠금 아래에서는 원장이 움직이지 않는다.
 */
export async function assertReservationInvariant(
  trx: DbTx,
  allocation: StockAllocationPort,
  skuId: string,
  warehouseId: string,
  removingQty: number,
): Promise<void> {
  const { onHand } = await readWarehouseAvailability(trx, skuId, warehouseId);
  const pinned = await allocation.pinnedQty({ skuId, warehouseId }, trx);
  if (violatesReservationInvariant(onHand, pinned, removingQty)) {
    throw new ConflictException({
      code: 'RESERVATION_PINNED',
      // 머리(«주문이 잡아 둔 재고라 줄일 수 없습니다»)는 물류앱이 이 거절을 알아보는 문구다 — 바꾸지 않는다
      message:
        `주문이 잡아 둔 재고라 줄일 수 없습니다(창고 재고 ${onHand}, 줄일 수량 ${removingQty}, 작업 중 예약 ${pinned}). ` +
        '작업에 들어간 주문의 예약이라 놓지 않습니다. ' +
        '실물이 없으면 실사로 그 위치를 세어 맞추세요 — 작업 중인 상자는 피킹 때 결품으로 처리합니다.',
    });
  }
}
