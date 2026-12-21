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

export function eventTypeOf(transitionType: TransitionTypeEnum): StockEventListType | null {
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
