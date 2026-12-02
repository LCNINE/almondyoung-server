import type { ShipmentLineView } from '../order-edit-target.reader';
import type { OrderEditRefusal, ShipmentMoveInput } from '../order-edit.types';

export type SkuQty = { skuId: string; qty: number };

/** 상자 줄의 SKU 별 합 — 같은 SKU 가 여러 줄이면 합친다. SKU id 순으로 고정한다 */
export function sumBySku(rows: SkuQty[]): SkuQty[] {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.skuId, (totals.get(row.skuId) ?? 0) + row.qty);
  return [...totals.entries()]
    .map(([skuId, qty]) => ({ skuId, qty }))
    .filter((row) => row.qty > 0)
    .sort((a, b) => (a.skuId < b.skuId ? -1 : a.skuId > b.skuId ? 1 : 0));
}

const blocked = (message: string): OrderEditRefusal => ({ code: 'ORDER_EDIT_BLOCKED', message });

/**
 * 줄 고르기 공통 판정(나누기·합치기·직배 나누기) — 거절이면 사유, 아니면 null.
 * 순수 함수다. «이 주문의 줄인가»는 줄의 `salesOrderId` 로만 가른다(주문이 없는 줄도 이 주문 것이 아니다).
 * 상자에 남는지는 다른 주문 줄까지 센 상자 합으로 본다.
 */
export function moveRefusal(
  lines: ShipmentLineView[],
  salesOrderId: string,
  moves: ShipmentMoveInput[],
  opts: { supplierBox: boolean },
): OrderEditRefusal | null {
  const ids = moves.map((move) => move.shipmentLineId);
  if (new Set(ids).size !== ids.length) return blocked('같은 줄을 두 번 골랐습니다');
  const byId = new Map(lines.map((line) => [line.id, line]));
  for (const move of moves) {
    const line = byId.get(move.shipmentLineId);
    if (!line || line.salesOrderId !== salesOrderId) {
      return { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자 줄이 아닙니다' };
    }
  }
  for (const move of moves) {
    const line = byId.get(move.shipmentLineId);
    if (line && move.qty > line.qty) return blocked(`${line.qty}개보다 많이 옮길 수 없습니다`);
  }
  if (opts.supplierBox && moves.some((move) => move.qty !== byId.get(move.shipmentLineId)?.qty)) {
    return blocked('입점사 상자는 줄째로만 나눌 수 있습니다');
  }
  const movedTotal = moves.reduce((sum, move) => sum + move.qty, 0);
  const boxTotal = lines.reduce((sum, line) => sum + line.qty, 0);
  if (movedTotal >= boxTotal) {
    return {
      code: 'ORDER_EDIT_NOTHING_TO_CHANGE',
      message: '상자에 남는 것이 없습니다 — 나누지 않아도 됩니다',
    };
  }
  return null;
}
