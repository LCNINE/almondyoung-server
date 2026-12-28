import { ORIGIN_CLOSED_MESSAGE } from '../inbound/kernel/inbound-receipt.kernel';
import type { ReservationHolder } from '../inbound/kernel/inbound-reservation-release.port';
import { overReceivableMessage } from '../procurement/services/purchase-order-status.rules';
import type { StockEventNoteStatus, StockEventSource } from '../stock-projection/services/stock-event-list';

export const READONLY_EVENT_MESSAGE = '이 기록은 수정할 수 없어요';
export const MIN_QUANTITY_MESSAGE = '1개부터 적을 수 있어요';

export interface StockEventEditPermissions {
  /** inventory.stock.operate */
  operate: boolean;
  /** inventory.stock.adjust */
  adjust: boolean;
  /** inventory.cost.read */
  cost: boolean;
}

export interface CurrentStockEvent {
  /** 남은 수량, 부호 없음 */
  quantity: number;
  warehouseId: string;
  supplierId: string | null;
  unitCost: number | null;
  memo: string | null;
  noteStatus: StockEventNoteStatus;
  inProgress: boolean;
}

interface RequestedValues {
  quantity?: number;
  warehouseId?: string;
  supplierId?: string;
  unitCost?: number;
  memo?: string;
  noteStatus?: StockEventNoteStatus;
}

export interface StockEventChanges {
  quantity?: number;
  warehouseId?: string;
  supplierId?: string;
  unitCost?: number;
  memo?: string | null;
  inProgress?: boolean;
  done?: true;
}

export interface StockEventEditFacts {
  kind: 'receipt' | 'adjust_up' | 'adjust_down' | 'readonly';
  /** 남은 수량, 부호 없음 */
  currentQty: number;
  source: StockEventSource | null;
  hasLocation: boolean;
  /** 받은 자리를 지금도 써서 더 넣을 수 있다 */
  canIncrease: boolean;
  putawayQty: number;
  returnedQty: number;
  /** 물류앱에서 아직 취소할 수 있는 오늘 적치가 있다 */
  putawayToday: boolean;
  /** 그 자리에서 지금 뺄 수 있는 수량. 작업 중인 주문이 잡은 수량은 뺀 값 */
  removableQty: number;
  heldQty: number;
  heldBy: readonly ReservationHolder[];
  /** 발주에 남은 수량. 발주 입고가 아니면 null */
  purchaseRemaining: number | null;
}

export interface StockEventEditLimits {
  minQuantity: number;
  maxQuantity: number | null;
  quantityLock: string | null;
  warehouseLock: string | null;
  deleteLock: string | null;
}

const textOrNull = (text: string | null): string | null => text?.trim() || null;

/** 보낸 값 가운데 지금 값과 다른 것만 고른다. */
export function changesOf(requested: RequestedValues, current: CurrentStockEvent): StockEventChanges {
  const { quantity, supplierId, unitCost, noteStatus } = requested;
  const warehouseId = requested.warehouseId?.toLowerCase();
  const supplier = supplierId?.toLowerCase();
  const changes: StockEventChanges = {};

  if (quantity !== undefined && quantity !== current.quantity) {
    changes.quantity = quantity;
  }
  if (warehouseId !== undefined && warehouseId !== current.warehouseId) {
    changes.warehouseId = warehouseId;
  }
  if (supplier !== undefined && supplier !== current.supplierId) {
    changes.supplierId = supplier;
  }
  if (unitCost !== undefined && unitCost !== current.unitCost) {
    changes.unitCost = unitCost;
  }
  if (requested.memo !== undefined && textOrNull(requested.memo) !== textOrNull(current.memo)) {
    changes.memo = textOrNull(requested.memo);
  }

  if (noteStatus === 'done') {
    const memo = changes.memo === undefined ? textOrNull(current.memo) : changes.memo;

    if (memo !== null || current.noteStatus !== 'done') {
      changes.done = true;
    }
  } else if (noteStatus !== undefined && (noteStatus === 'in_progress') !== current.inProgress) {
    changes.inProgress = noteStatus === 'in_progress';
  }

  return changes;
}

/** 바꿀 권한이 없는 항목이 하나라도 있으면 그 문구. 없으면 null */
export function deniedMessage(
  changes: StockEventChanges,
  { operate, adjust, cost }: StockEventEditPermissions,
  { isReceipt, currentQty }: { isReceipt: boolean; currentQty: number },
): string | null {
  const reducesReceipt = isReceipt && changes.quantity !== undefined && changes.quantity < currentQty;
  const editsNote = changes.memo !== undefined || changes.inProgress !== undefined || changes.done !== undefined;

  if (changes.quantity !== undefined && !(reducesReceipt ? operate : adjust)) {
    return '수량을 고칠 권한이 없어요';
  }
  if (changes.warehouseId !== undefined && !adjust) {
    return '창고를 고칠 권한이 없어요';
  }
  if (changes.supplierId !== undefined && !adjust) {
    return '공급처를 고칠 권한이 없어요';
  }
  if (changes.unitCost !== undefined && !(adjust && cost)) {
    return '원가를 고칠 권한이 없어요';
  }
  if (editsNote && !operate) {
    return '작업메모를 고칠 권한이 없어요';
  }

  return null;
}

function usedReason({ putawayQty, returnedQty }: StockEventEditFacts): string | null {
  if (putawayQty > 0 && returnedQty > 0) {
    return `${putawayQty}개를 이미 선반에 넣고 ${returnedQty}개를 이미 회송해서`;
  }
  if (putawayQty > 0) {
    return `${putawayQty}개를 이미 선반에 넣어서`;
  }

  return returnedQty > 0 ? `${returnedQty}개를 이미 회송해서` : null;
}

/** 그 자리의 재고를 더 뺄 수 없는 까닭과, 그때 할 일을 붙인 문구를 만든다. */
function stockLimitMessage({ heldQty, heldBy }: StockEventEditFacts, blocked: string): string {
  if (heldQty === 0) {
    return `그 자리에 남은 재고가 모자라서 ${blocked}`;
  }

  const orders = heldBy.map(({ orderNo, quantity }) => `${orderNo ?? '번호 없음'}(${quantity}개)`).join(', ');

  return `작업 중인 주문 ${orders}이 잡고 있어 ${blocked}. 그 주문의 송장을 취소한 뒤 다시 해 주세요`;
}

function quantityLockOf(facts: StockEventEditFacts): string | null {
  if (facts.kind === 'readonly') {
    return READONLY_EVENT_MESSAGE;
  }
  if (facts.source === 'inbound_shipment') {
    return '상자로 받은 입고라 수량을 바꿀 수 없어요.';
  }

  return facts.hasLocation ? null : '자리를 알 수 없는 기록이라 수량을 바꿀 수 없어요.';
}

function warehouseLockOf(facts: StockEventEditFacts): string | null {
  if (facts.kind === 'readonly') {
    return READONLY_EVENT_MESSAGE;
  }
  if (facts.kind !== 'receipt') {
    return '재고 조정 기록은 창고를 바꿀 수 없어요.';
  }
  if (facts.source === 'inbound_shipment') {
    return '상자로 받은 입고라 창고를 바꿀 수 없어요.';
  }

  const used = usedReason(facts);

  if (used) {
    return `${used} 창고를 바꿀 수 없어요.`;
  }
  if (facts.removableQty >= facts.currentQty) {
    return null;
  }

  return `${stockLimitMessage(facts, '창고를 바꿀 수 없어요')}.`;
}

function deleteLockOf(facts: StockEventEditFacts): string | null {
  if (facts.kind === 'readonly') {
    return READONLY_EVENT_MESSAGE;
  }
  if (facts.kind === 'adjust_down') {
    return null;
  }
  if (facts.source === 'inbound_shipment') {
    return '상자로 받은 입고라 물류앱에서 상자째 취소해야 해요.';
  }
  if (facts.returnedQty > 0) {
    return `${facts.returnedQty}개를 이미 회송해서 삭제할 수 없어요.`;
  }

  if (facts.putawayQty > 0) {
    const nextStep = facts.putawayToday
      ? '삭제하려면 물류앱에서 적치를 먼저 취소해 주세요.'
      : '적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요.';

    return `${facts.putawayQty}개를 이미 선반에 넣어서 삭제할 수 없어요. ${nextStep}`;
  }

  return facts.removableQty >= facts.currentQty ? null : `${stockLimitMessage(facts, '삭제할 수 없어요')}.`;
}

function quantityRangeOf(facts: StockEventEditFacts): Pick<StockEventEditLimits, 'minQuantity' | 'maxQuantity'> {
  const { kind, currentQty, removableQty, purchaseRemaining } = facts;

  if (quantityLockOf(facts)) {
    return { minQuantity: currentQty, maxQuantity: currentQty };
  }
  if (kind === 'adjust_down') {
    return { minQuantity: 1, maxQuantity: currentQty + removableQty };
  }

  const minQuantity = Math.max(1, currentQty - removableQty);

  if (!facts.canIncrease) {
    return { minQuantity, maxQuantity: currentQty };
  }

  return { minQuantity, maxQuantity: purchaseRemaining === null ? null : currentQty + purchaseRemaining };
}

export function limitsOf(facts: StockEventEditFacts): StockEventEditLimits {
  return {
    ...quantityRangeOf(facts),
    quantityLock: quantityLockOf(facts),
    warehouseLock: warehouseLockOf(facts),
    deleteLock: deleteLockOf(facts),
  };
}

/** 그 수량으로 고칠 수 없으면 까닭. 고칠 수 있으면 null */
export function quantityProblem(quantity: number, facts: StockEventEditFacts): string | null {
  const lock = quantityLockOf(facts);
  const { minQuantity, maxQuantity } = quantityRangeOf(facts);

  if (quantity < 1) {
    return MIN_QUANTITY_MESSAGE;
  }
  if (lock) {
    return lock;
  }

  if (quantity < minQuantity) {
    const blocked = `${minQuantity}개보다 적게 줄일 수 없어요`;
    const used = facts.putawayQty + facts.returnedQty === minQuantity ? usedReason(facts) : null;

    return used ? `${used} ${blocked}` : stockLimitMessage(facts, blocked);
  }
  if (maxQuantity === null || quantity <= maxQuantity) {
    return null;
  }

  if (!facts.canIncrease) {
    return ORIGIN_CLOSED_MESSAGE;
  }

  return facts.purchaseRemaining === null
    ? stockLimitMessage(facts, `${maxQuantity}개보다 많이 뺄 수 없어요`)
    : overReceivableMessage(facts.purchaseRemaining);
}
