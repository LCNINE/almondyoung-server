import { stockReasonText } from '@packages/domain-types/stock-event-reason';
import { parseServerError } from '@/lib/api/server-error';
import type {
  StockEventDetailDto,
  StockEventNoteStatus,
  UpdateStockEventRequest,
} from '@/lib/types/dto/inventory';
import { holdersText } from '../../inbound/lib/receipt-line-cancel';
import { cancelBlock } from './event-row';
import { numberText } from './stock-row';
import { refusalText } from './stock-write';

const STAGING_NAME = '입고존';
const MAX_QUANTITY = 2147483647;

/** 사람이 손댄 칸만 들어 있다. 나머지는 읽은 값을 보인다 */
export type EditDraft = {
  quantity?: string;
  warehouseId?: string;
  supplierId?: string;
  cost?: string;
  noteStatus?: StockEventNoteStatus;
  memo?: string;
};

export type EditChanges = Omit<
  UpdateStockEventRequest,
  'eventId' | 'lastEditId' | 'seenMemo' | 'seenNoteStatus'
>;

export function parseNumber(text: string): number | null {
  const digits = text.replace(/,/g, '').trim();
  const value = Number(digits);

  return /^\d+$/.test(digits) && Number.isSafeInteger(value) ? value : null;
}

export const currentQuantity = (event: StockEventDetailDto) =>
  Math.abs(event.quantity);

export function editValues(
  event: StockEventDetailDto,
  draft: EditDraft
): Required<EditDraft> {
  const { unitCost } = event;

  return {
    quantity: numberText(currentQuantity(event)),
    warehouseId: event.warehouseId,
    supplierId: event.supplierId ?? '',
    cost: typeof unitCost === 'number' ? numberText(unitCost) : '',
    // 완료하면 다음 메모는 미지정에서 다시 시작한다
    noteStatus: event.noteStatus === 'in_progress' ? 'in_progress' : 'none',
    memo: event.memo ?? '',
    ...draft,
  };
}

export function editChanges(
  event: StockEventDetailDto,
  draft: EditDraft
): EditChanges {
  const before = editValues(event, {});
  const after = editValues(event, draft);
  const quantity = parseNumber(after.quantity);
  const cost = parseNumber(after.cost);
  const memo = after.memo.trim();
  const changes: EditChanges = {};

  if (quantity !== null && quantity !== currentQuantity(event)) {
    changes.quantity = quantity;
  }
  if (after.warehouseId !== before.warehouseId) {
    changes.warehouseId = after.warehouseId;
  }
  if (after.supplierId && after.supplierId !== before.supplierId) {
    changes.supplierId = after.supplierId;
  }
  if (cost !== null && cost !== event.unitCost) changes.unitCost = cost;
  if (after.noteStatus !== before.noteStatus) {
    changes.noteStatus = after.noteStatus;
  }
  if (memo !== before.memo.trim()) changes.memo = memo;

  return changes;
}

export type EditRights = {
  operate: boolean;
  adjust: boolean;
  /** 원가를 볼 수 있다 */
  cost: boolean;
  /** 공급처 목록을 볼 수 있다 */
  supplier: boolean;
};

export type EditField = keyof EditDraft;

const FIELD_LABELS: Record<EditField, string> = {
  quantity: '수량',
  warehouseId: '창고',
  supplierId: '공급처',
  cost: '원가',
  noteStatus: '처리여부',
  memo: '작업메모',
};

const EDIT_FIELDS = [
  'quantity',
  'warehouseId',
  'supplierId',
  'cost',
  'noteStatus',
  'memo',
] as const satisfies readonly EditField[];

export function editableFields(
  event: StockEventDetailDto,
  { operate, adjust, cost, supplier }: EditRights
): Record<EditField, boolean> {
  return {
    quantity: !event.quantityLock && (adjust || (!!event.lineId && operate)),
    warehouseId: !event.warehouseLock && adjust,
    supplierId: supplier && adjust,
    cost: cost && adjust && event.unitCost !== undefined,
    noteStatus: operate,
    memo: operate,
  };
}

export function keepFields(
  draft: EditDraft,
  keep: (field: EditField) => boolean
): EditDraft {
  const kept = { ...draft };

  for (const field of EDIT_FIELDS) {
    if (!keep(field)) delete kept[field];
  }

  return kept;
}

const comparable = (field: EditField, text: string) =>
  field === 'quantity' || field === 'cost'
    ? (parseNumber(text) ?? text.trim())
    : text.trim();

/** 적은 값이 저장된 값과 같다 */
export const isStored = (
  event: StockEventDetailDto,
  field: EditField,
  text: string
) =>
  comparable(field, text) === comparable(field, editValues(event, {})[field]);

const storedValue = (event: StockEventDetailDto, field: EditField) =>
  field === 'noteStatus' ? event.noteStatus : editValues(event, {})[field];

/** 새로 불러온 기록에 적던 값을 옮긴다. 손대지 않은 칸은 새 값을 따른다 */
export function rebaseDraft(
  before: StockEventDetailDto,
  after: StockEventDetailDto,
  draft: EditDraft,
  rights: EditRights
): { draft: EditDraft; dropped: EditField[]; overlaps: EditField[] } {
  const editable = editableFields(after, rights);
  const touched = EDIT_FIELDS.filter((field) => {
    const text = draft[field];

    return text !== undefined && !isStored(before, field, text);
  });
  const kept = touched.filter((field) => editable[field]);

  return {
    draft: keepFields(draft, (field) => kept.some((item) => item === field)),
    dropped: touched.filter((field) => !editable[field]),
    overlaps: kept.filter(
      (field) => storedValue(before, field) !== storedValue(after, field)
    ),
  };
}

export function reloadedText(dropped: EditField[]): string {
  if (dropped.length === 0) {
    return '새로 불러왔어요. 적어 둔 값은 그대로 두었으니 확인한 뒤 저장해 주세요';
  }

  const labels = dropped.map((field) => FIELD_LABELS[field]).join(', ');

  return `새로 불러왔어요. 이제 고칠 수 없는 ${labels} 칸은 저장된 값으로 되돌렸어요. 나머지 값은 확인한 뒤 저장해 주세요`;
}

const NOTE_STATUS_ENDINGS: Record<StockEventNoteStatus, string> = {
  none: '미지정이에요',
  in_progress: '처리중이에요',
  done: '처리완료예요',
};

/** 뺀 조정은 수량을 부호 없이 적으므로 화면에서만 붙인다 */
export const minusOf = ({ transitionType }: StockEventDetailDto) =>
  transitionType === 'ADJUST_DOWN' ? '-' : '';

/** 남이 먼저 고친 칸 아래에 보이는 새 값 */
export function storedText(
  event: StockEventDetailDto,
  field: EditField
): string {
  const { quantity, cost, memo } = editValues(event, {});

  switch (field) {
    case 'quantity':
      return `지금 저장된 값은 ${minusOf(event)}${quantity}개예요`;
    case 'cost':
      return cost
        ? `지금 저장된 값은 ${cost}원이에요`
        : '지금 저장된 원가는 없어요';
    case 'noteStatus':
      return `지금 저장된 값은 ${NOTE_STATUS_ENDINGS[event.noteStatus]}`;
    case 'memo':
      return memo.trim()
        ? `지금 저장된 메모: ${memo}`
        : '지금 저장된 메모는 비어 있어요';
    case 'warehouseId':
      return `지금 저장된 값: ${event.warehouseName}`;
    case 'supplierId':
      return `지금 저장된 값: ${event.supplierName ?? '없음'}`;
  }
}

/** 그 자리의 재고를 더 뺄 수 없는 까닭과 할 일 */
function stockLimitText(
  { heldBy }: StockEventDetailDto,
  blocked: string
): string {
  return heldBy.length > 0
    ? `작업 중인 주문 ${holdersText(heldBy)}이 잡고 있어 ${blocked}. 그 주문의 송장을 취소한 뒤 다시 해 주세요`
    : `그 자리에 남은 재고가 모자라서 ${blocked}`;
}

function minimumProblem(event: StockEventDetailDto): string {
  const { putawayQty, returnedQty, minQuantity } = event;
  const blocked = `${numberText(minQuantity)}개보다 적게 줄일 수 없어요`;

  if (putawayQty + returnedQty !== minQuantity) {
    return stockLimitText(event, blocked);
  }

  const used = [
    putawayQty > 0 && `${numberText(putawayQty)}개를 이미 선반에 넣`,
    returnedQty > 0 && `${numberText(returnedQty)}개를 이미 회송`,
  ].filter(Boolean);

  return `${used.join('고 ')}${returnedQty > 0 ? '해서' : '어서'} ${blocked}`;
}

function maximumProblem(event: StockEventDetailDto, max: number): string {
  if (event.source === 'purchase_order') {
    if (max === currentQuantity(event)) {
      return '지금은 수량을 늘릴 수 없어요. 더 받은 것은 직접 입고로 받아 주세요';
    }

    return `발주에 남은 수량은 ${numberText(max - currentQuantity(event))}개예요. 넘는 수량은 직접 입고로 받아 주세요`;
  }

  return event.transitionType === 'ADJUST_DOWN'
    ? stockLimitText(event, `${numberText(max)}개보다 많이 뺄 수 없어요`)
    : '받은 자리를 지금은 쓰지 않아서 늘릴 수 없어요. 직접 입고로 받아 주세요';
}

/** 그 수량으로 저장할 수 없는 까닭 */
export function quantityProblem(
  event: StockEventDetailDto,
  text: string,
  { operate, adjust }: { operate: boolean; adjust: boolean }
): string | null {
  const quantity = parseNumber(text);
  const current = currentQuantity(event);
  const { minQuantity, maxQuantity } = event;

  if (quantity === null || quantity < 1) return '1개부터 적을 수 있어요';
  if (quantity === current) return null;

  if (quantity < minQuantity) return minimumProblem(event);

  if (maxQuantity !== null && quantity > maxQuantity) {
    return maximumProblem(event, maxQuantity);
  }

  if (quantity > current && !adjust) {
    return `늘릴 권한이 없어요. ${numberText(current)}개까지 적을 수 있어요`;
  }
  if (quantity < current && !(event.lineId ? operate : adjust)) {
    return `줄일 권한이 없어요. ${numberText(current)}개부터 적을 수 있어요`;
  }

  return quantity > MAX_QUANTITY ? '수량이 너무 커요' : null;
}

/** 선반으로 바로 받았다. 창고를 옮긴 입고는 새 창고의 입고존에 있고 자리 이름이 비어 온다 */
export const receivedOnShelf = ({ locationName }: StockEventDetailDto) =>
  !!locationName && locationName !== STAGING_NAME;

/** 그 수량으로 저장하면 재고와 발주에 일어나는 일 */
export function quantityEffect(
  event: StockEventDetailDto,
  quantity: number,
  warehouseId = event.warehouseId
): string {
  const delta = quantity - currentQuantity(event);
  const count = `${numberText(Math.abs(delta))}개`;

  if (delta === 0) return '';

  if (!event.lineId) {
    const grows =
      event.transitionType === 'ADJUST_DOWN' ? delta < 0 : delta > 0;

    return `재고가 ${count} ${grows ? '늘어요' : '줄어요'}.`;
  }

  const fromPurchase = event.source === 'purchase_order';

  if (delta < 0) {
    return `${count}를 취소해요.${fromPurchase ? ` 발주에서 ${count}가 다시 미입고로 돌아가요.` : ''}`;
  }

  const onShelf = warehouseId === event.warehouseId && receivedOnShelf(event);

  return `${count}를 더 입고해요. 늘어난 수량은 ${onShelf ? '받은 자리' : STAGING_NAME}에 들어가요.${fromPurchase ? ` 발주에서 받은 수량도 ${count} 늘어나요.` : ''}`;
}

export function costFromAmount(amountText: string, quantityText: string) {
  const amount = parseNumber(amountText);
  const quantity = parseNumber(quantityText);

  return amount !== null && quantity
    ? numberText(Math.round(amount / quantity))
    : '';
}

export function costProblem(
  { unitCost }: StockEventDetailDto,
  text: string
): string | null {
  const unknown = typeof unitCost !== 'number' && !text.trim();

  return unknown || parseNumber(text) !== null
    ? null
    : '원가를 숫자로 적어 주세요';
}

export function noteProblem(
  event: StockEventDetailDto,
  draft: EditDraft
): string | null {
  const { noteStatus, memo } = editValues(event, draft);

  return noteStatus === 'done' && !memo.trim()
    ? '작업메모를 적어 주세요'
    : null;
}

/** 삭제하면 빠지는 수량. 남은 수량을 전부 지울 수 없으면 null */
export function deletableQuantity(event: StockEventDetailDto): number | null {
  const quantity = currentQuantity(event);

  if (event.deleteLock) return null;
  if (event.lineId && event.cancelableQty !== quantity) return null;

  return quantity;
}

const PLAIN_REASONS = ['RETURN', 'putaway_internal_move'];

/** 사람이 읽을 수 있는 사유. 기계가 남긴 영문은 보이지 않는다 */
export function eventReason(event: StockEventDetailDto): string | null {
  const reason = event.reason?.replace(/^DAMAGE: /, '') ?? '';

  if (PLAIN_REASONS.includes(reason)) return cancelBlock(event);

  return /[가-힣]/.test(reason) ? stockReasonText(reason) : null;
}

export function editErrorText(err: unknown): string {
  const { status, message } = parseServerError(err);

  return status === 403 && /[가-힣]/.test(message) ? message : refusalText(err);
}
