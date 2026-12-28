import { addDays, format, parseISO } from 'date-fns';
import { fromZonedTime } from 'date-fns-tz';
import type { TransitionTypeEnum } from '../../schema/enum-values';
import type { InboundReceiptLine } from '../../schema/inventory.schema';
import type { StockEventListRowDto, StockEventListTotalsDto } from '../dto/stock-event-list.dto';

export const STOCK_EVENT_LIST_TYPES = ['in', 'out', 'adjust', 'move'] as const;
export type StockEventListType = (typeof STOCK_EVENT_LIST_TYPES)[number];

export const STOCK_EVENT_SEARCH_BY = ['all', 'supplier', 'product', 'option', 'barcode'] as const;
export type StockEventSearchBy = (typeof STOCK_EVENT_SEARCH_BY)[number];

export const STOCK_EVENT_NOTE_STATUSES = ['none', 'in_progress', 'done'] as const;
export type StockEventNoteStatus = (typeof STOCK_EVENT_NOTE_STATUSES)[number];

export type StockEventSource = InboundReceiptLine['source'];

const TRANSITIONS_BY_TYPE: Record<StockEventListType, TransitionTypeEnum[]> = {
  in: ['RECEIVE'],
  out: ['SHIP'],
  adjust: ['ADJUST_UP', 'ADJUST_DOWN', 'SCRAP'],
  move: ['MOVE'],
};

const KST = 'Asia/Seoul';

export const MANUAL_OUT_REASON = '출고';
export const MANUAL_OUT_REASON_PREFIX = `${MANUAL_OUT_REASON} · `;
const RETURN_REASON = 'RETURN';

// 출고 창에서 뺀 재고는 ADJUST_DOWN 으로 쌓이고 사유가 출고로 시작한다. 목록에서는 출고로 보인다.
function isManualOut(transitionType: TransitionTypeEnum, reason: string | null): boolean {
  return (
    transitionType === 'ADJUST_DOWN' &&
    (reason === MANUAL_OUT_REASON || (reason ?? '').startsWith(MANUAL_OUT_REASON_PREFIX))
  );
}

export function eventTypeOf(
  transitionType: TransitionTypeEnum,
  reason: string | null = null,
): StockEventListType | null {
  if (isManualOut(transitionType, reason)) {
    return 'out';
  }

  const found = STOCK_EVENT_LIST_TYPES.find((type) => TRANSITIONS_BY_TYPE[type].includes(transitionType));

  return found ?? null;
}

export function transitionsOf(type: StockEventListType | undefined): TransitionTypeEnum[] {
  if (type) {
    return TRANSITIONS_BY_TYPE[type];
  }

  return STOCK_EVENT_LIST_TYPES.flatMap((each) => TRANSITIONS_BY_TYPE[each]);
}

export function signedQuantity(row: {
  transitionType: TransitionTypeEnum;
  quantity: number;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  warehouseId: string;
}): number {
  const leftWarehouse = row.fromWarehouseId === row.warehouseId && row.toWarehouseId !== row.warehouseId;

  return leftWarehouse ? -row.quantity : row.quantity;
}

export function isEditableStockEvent(row: {
  transitionType: TransitionTypeEnum;
  reason: string | null;
  lineId: string | null;
}): boolean {
  if (row.lineId) return true;
  if (row.transitionType === 'ADJUST_UP') return true;

  return (
    row.transitionType === 'ADJUST_DOWN' && row.reason !== RETURN_REASON && !isManualOut(row.transitionType, row.reason)
  );
}

/** 창고 하나를 보면 그 창고 안에서만 옮긴 것, 모든 창고를 보면 창고 사이까지 옮긴 것 */
function isInnerMove(
  row: { fromWarehouseId: string | null; toWarehouseId: string | null },
  askedWarehouseId: string | undefined,
): boolean {
  if (!row.fromWarehouseId || !row.toWarehouseId) return false;

  return !askedWarehouseId || row.fromWarehouseId === row.toWarehouseId;
}

export interface StockEventSourceRow extends Omit<
  StockEventListRowDto,
  'occurredAt' | 'recordedAt' | 'type' | 'barcode' | 'cancelled' | 'isReversal' | 'editable' | 'unitCost' | 'amount'
> {
  occurredAt: Date;
  recordedAt: Date;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  unitCost: number | null;
}

export function toStockEventListRows(
  rows: StockEventSourceRow[],
  options: { includeCost: boolean; askedWarehouseId?: string },
  barcodes: ReadonlyMap<string, string> = new Map(),
): StockEventListRowDto[] {
  return rows.flatMap(({ fromWarehouseId, toWarehouseId, unitCost, ...row }) => {
    const type = eventTypeOf(row.transitionType, row.reason);

    if (!type) {
      return [];
    }

    const sides = { fromWarehouseId, toWarehouseId };
    const quantity = signedQuantity({ ...row, ...sides });
    const amount = unitCost === null || isInnerMove(sides, options.askedWarehouseId) ? null : unitCost * quantity;

    return [
      {
        ...row,
        occurredAt: row.occurredAt.toISOString(),
        recordedAt: row.recordedAt.toISOString(),
        type,
        barcode: barcodes.get(row.skuId) ?? null,
        quantity,
        cancelled: false,
        isReversal: false,
        editable: isEditableStockEvent(row),
        ...(options.includeCost ? { unitCost, amount } : {}),
      },
    ];
  });
}

export function toStockEventTotals(
  { inAmount, outAmount, ...quantities }: Required<StockEventListTotalsDto>,
  includeCost: boolean,
): StockEventListTotalsDto {
  return includeCost ? { ...quantities, inAmount, outAmount } : quantities;
}

/** 검색어의 %, _, \ 를 글자 그대로 찾는 부분일치 패턴 */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (letter) => `\\${letter}`)}%`;
}

export function kstDayRange(from: string, to: string): { start: Date; end: Date } {
  const dayAfterTo = format(addDays(parseISO(to), 1), 'yyyy-MM-dd');

  return {
    start: fromZonedTime(`${from}T00:00:00`, KST),
    end: fromZonedTime(`${dayAfterTo}T00:00:00`, KST),
  };
}

export function daysBetween(from: string, to: string): number {
  const millisPerDay = 24 * 60 * 60 * 1000;

  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / millisPerDay;
}
