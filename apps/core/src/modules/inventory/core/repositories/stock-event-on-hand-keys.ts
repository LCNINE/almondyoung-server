import { StockStateEnum } from '../../schema/enum-values';
import { OnHandChange } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { StockKeyRef } from '../../shared/ports/stock-allocation.port';

/** 원장 이벤트에서 ON_HAND 합을 가늠하는 데 필요한 칸 */
export interface OnHandSides {
  skuId: string;
  fromWarehouseId: string | null;
  fromState: StockStateEnum | null;
  toWarehouseId: string | null;
  toState: StockStateEnum | null;
}

/**
 * 그 이벤트로 **창고의 ON_HAND 합이 바뀌는** (창고, SKU) — 배정 맞추기가 다시 볼 키다 (설계 §5).
 * 배정은 창고 단위 ON_HAND 합만 보므로 위치만 옮기는 같은 창고 안 ON_HAND → ON_HAND 는 키가 없다.
 * ON_HAND 가 아닌 쪽(이송 중·반품·불량)은 세지 않는다. 수량은 늘 양수라 «한쪽만 ON_HAND» 면 합이 바뀐다.
 * 역분개는 반대 이벤트(from/to 를 뒤집은 행)에 그대로 쓴다.
 */
export function onHandKeysOf(event: OnHandSides): StockKeyRef[] {
  const from = event.fromState === 'ON_HAND' ? event.fromWarehouseId : null;
  const to = event.toState === 'ON_HAND' ? event.toWarehouseId : null;
  if (from && from === to) return [];
  return [from, to]
    .filter((warehouseId): warehouseId is string => Boolean(warehouseId))
    .map((warehouseId) => ({ warehouseId, skuId: event.skuId }));
}

/**
 * 같은 키에 ON_HAND 합의 증감을 붙인다 — 빠지는 쪽은 −수량, 들어오는 쪽은 +수량.
 * 원장 명령이 (SKU, 창고) 잠금을 잡기 전에 «이 변화로 배정이 바뀔 상자»를 먼저 잠그는 데 쓴다(`StockAllocationPort.lockBoxes`).
 */
export function onHandChangesOf(event: OnHandSides & { quantity: number }): (StockKeyRef & { delta: number })[] {
  return onHandKeysOf(event).map((key) => ({
    ...key,
    delta:
      event.fromState === 'ON_HAND' && event.fromWarehouseId === key.warehouseId ? -event.quantity : event.quantity,
  }));
}

export function recalculationChangesOf(event: OnHandSides & { quantity: number }): OnHandChange[] {
  const transferredFrom = event.fromState === 'IN_TRANSFER' ? event.fromWarehouseId : null;

  return onHandChangesOf(event).map((change) => (transferredFrom ? { ...change, transferredFrom } : change));
}
