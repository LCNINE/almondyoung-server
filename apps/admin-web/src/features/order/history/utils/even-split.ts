import type { WorkBoxLine } from '@/lib/api/domains/orders/order-work-view.client';
import type { SplitShipmentRequest } from '@/lib/types/dto/fulfillment';

/** 판매 수량 units 개를 parts 개의 상자로 나눌 때 상자별 판매 수량. 남는 수량은 앞 상자부터 */
export function evenUnits(units: number, parts: number): number[] {
  return Array.from(
    { length: parts },
    (_, i) => Math.floor(units / parts) + (i < units % parts ? 1 : 0)
  );
}

/** 판매 수량 part 개만큼을 새 상자로 옮기는 요청. 구성 수량이 맞지 않으면 null */
export function unitMoves(
  lines: Pick<WorkBoxLine, 'shipmentLineId' | 'lineVersion' | 'qty'>[],
  unitsInBox: number,
  part: number
): SplitShipmentRequest['moves'] | null {
  const moves = lines.map((line) => ({
    shipmentLineId: line.shipmentLineId,
    expectedLineVersion: line.lineVersion,
    qty: (line.qty / unitsInBox) * part,
  }));

  return moves.length > 0 && moves.every((m) => Number.isInteger(m.qty))
    ? moves
    : null;
}
