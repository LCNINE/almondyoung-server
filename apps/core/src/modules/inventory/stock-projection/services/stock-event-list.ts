import { addDays, format, parseISO } from 'date-fns';
import { fromZonedTime } from 'date-fns-tz';
import type { TransitionTypeEnum } from '../../schema/enum-values';

export const STOCK_EVENT_LIST_TYPES = ['in', 'out', 'adjust', 'move'] as const;
export type StockEventListType = (typeof STOCK_EVENT_LIST_TYPES)[number];

const TRANSITIONS_BY_TYPE: Record<StockEventListType, TransitionTypeEnum[]> = {
  in: ['RECEIVE'],
  out: ['SHIP'],
  adjust: ['ADJUST_UP', 'ADJUST_DOWN', 'SCRAP'],
  move: ['MOVE'],
};

const KST = 'Asia/Seoul';

export const MANUAL_OUT_REASON = '출고';
export const MANUAL_OUT_REASON_PREFIX = `${MANUAL_OUT_REASON} · `;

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

export interface StockEventSourceRow {
  id: string;
  occurredAt: Date;
  transitionType: TransitionTypeEnum;
  quantity: number;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  reason: string | null;
  voidedByEventId: string | null;
  reversalOfEventId: string | null;
  skuId: string;
  skuName: string;
  groupName: string | null;
  locationCode: string | null;
  locationName: string | null;
  actorId: string | null;
}

export interface StockEventListRow {
  id: string;
  occurredAt: string;
  type: StockEventListType;
  transitionType: TransitionTypeEnum;
  skuId: string;
  skuName: string;
  groupName: string | null;
  locationCode: string | null;
  locationName: string | null;
  quantity: number;
  reason: string | null;
  actorId: string | null;
  cancelled: boolean;
  isReversal: boolean;
  receiptId: string | null;
  lineId: string | null;
  memo: string | null;
}

export interface ReceiptLineLink {
  receiptId: string;
  lineId: string;
  memo: string | null;
}

export function toStockEventListRows(
  rows: StockEventSourceRow[],
  warehouseId: string,
  reversedIds: ReadonlySet<string> = new Set(),
  receiptLinks: ReadonlyMap<string, ReceiptLineLink> = new Map(),
): StockEventListRow[] {
  return rows.flatMap((row) => {
    const listType = eventTypeOf(row.transitionType, row.reason);

    if (!listType) {
      return [];
    }

    return [
      {
        id: row.id,
        occurredAt: row.occurredAt.toISOString(),
        type: listType,
        transitionType: row.transitionType,
        skuId: row.skuId,
        skuName: row.skuName,
        groupName: row.groupName,
        locationCode: row.locationCode,
        locationName: row.locationName,
        quantity: signedQuantity({ ...row, warehouseId }),
        reason: row.reason,
        actorId: row.actorId,
        cancelled: row.voidedByEventId !== null || reversedIds.has(row.id),
        isReversal: row.reversalOfEventId !== null,
        receiptId: receiptLinks.get(row.id)?.receiptId ?? null,
        lineId: receiptLinks.get(row.id)?.lineId ?? null,
        memo: receiptLinks.get(row.id)?.memo ?? null,
      },
    ];
  });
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
