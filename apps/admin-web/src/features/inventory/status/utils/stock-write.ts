import { useRef } from 'react';
import { getServerDenyMessage, parseServerError } from '@/lib/api/server-error';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import type { BarcodeDto, StockDetailDto } from '@/lib/types/dto/inventory';

export class StockError extends Error {}

export class ResultUnknownError extends StockError {
  constructor(windowName: string) {
    super(
      `결과를 확인하지 못했어요. ${windowName} 창을 다시 열어 확인해 주세요`
    );
  }
}

export const SCANNED_INTO_QTY =
  '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요';
export const NOT_A_QUANTITY =
  '수량칸에 숫자가 아닌 글자가 있어요. 지우고 수량을 다시 넣어 주세요';
export const RESULT_UNKNOWN =
  '저장 결과를 확인하지 못했어요. 그대로 다시 누르면 두 번 반영되지 않아요';
export const STOCK_CHANGED =
  '그 사이 재고가 바뀌었어요. 창을 닫고 다시 열어 주세요';
export const ALREADY_REJECTED =
  '이미 거절된 요청이에요. 필요하면 새로 해 주세요';
export const REPEATED = 'RECENT_SAME_STOCK_CHANGE';
export const MEMO_MAX = 200;
export const QUANTITY_CELL =
  'w-[90px] text-right aria-invalid:border-[#a94442] aria-invalid:bg-[#f2dede]';
export const INVALID_CELL =
  'aria-invalid:border-[#d70015] aria-invalid:bg-white aria-invalid:ring-1 aria-invalid:ring-[#d70015]';

export const ADJUST_REASONS = [
  '실사 조정',
  '파손',
  '분실',
  '반환',
  '기타',
] as const;

export const scannedIntoQty = (value: string) => value.length >= 8;

export const isQuantityText = (value: string) => /^[0-9]*$/.test(value);

export function quantityProblem(values: string[]): string | null {
  if (!values.every(isQuantityText)) return NOT_A_QUANTITY;

  return values.some(scannedIntoQty) ? SCANNED_INTO_QTY : null;
}

export function adjustReasonText(reason: string, memo: string): string {
  return ['재고조정', reason, memo.trim()].filter(Boolean).join(' · ');
}

export function stockErrorText(err: unknown): string {
  if (err instanceof StockError) return err.message;

  const { code, message } = parseServerError(err);

  if (code === 'STOCK_QUANTITY_CHANGED') return STOCK_CHANGED;
  if (code === REPEATED) return message;
  if (code === 'OPERATION_ABANDONED') return ALREADY_REJECTED;
  if (code === 'INBOUND_ORIGIN_STOCK_PROTECTED') {
    return '아직 적치하지 않은 입고 수량은 줄일 수 없어요. 먼저 적치해 주세요';
  }
  if (code === 'INBOUND_ORIGIN_STOCK_INCONSISTENT') {
    return '입고 대기·출고 작업 수량이 현재재고와 맞지 않아요. 관리자에게 문의해 주세요';
  }
  if (code === 'BATCH_CONTROLLED_STOCK') {
    return '출고 작업에 잡혀 있는 수량은 줄일 수 없어요';
  }

  const text = getServerDenyMessage(err);

  return text === UNKNOWN_RESULT_MESSAGE ? RESULT_UNKNOWN : text;
}

/** 서버가 말해 준 거절 이유를 그대로 보인다. */
export function refusalText(err: unknown): string {
  const { status, message } = parseServerError(err);
  const refused = status !== null && [400, 404, 409].includes(status);

  return refused && /[가-힣]/.test(message) ? message : stockErrorText(err);
}

const REJECTED_STATUS = [400, 404, 422];
const REJECTED_CODES = [
  'STOCK_QUANTITY_CHANGED',
  'OPERATION_ABANDONED',
  REPEATED,
  'BATCH_CONTROLLED_STOCK',
  'INBOUND_ORIGIN_STOCK_PROTECTED',
  'INBOUND_ORIGIN_STOCK_INCONSISTENT',
  'MOVEMENT_DESTINATION_INACTIVE',
];

/** 서버가 반영하지 않기로 확정해 같은 키를 다시 받지 않는다. 그 밖의 409(처리 중, 잠금 다툼)는 같은 키로 다시 보낸다. */
export function keyRejected(err: unknown): boolean {
  const { status, code } = parseServerError(err);

  if (status === 409) return REJECTED_CODES.includes(code ?? '');

  return status !== null && REJECTED_STATUS.includes(status);
}

const UNKNOWN_STATUS = [401, 408, 429];

export function maybeApplied(err: unknown, wasUnsure: boolean): boolean {
  if (keyRejected(err)) return false;

  const { status } = parseServerError(err);

  if (status === null || status >= 500) return true;

  return wasUnsure || UNKNOWN_STATUS.includes(status);
}

export const onHandRows = (details: StockDetailDto[]) =>
  details.filter((row) => row.stockState === 'ON_HAND' && row.quantity !== 0);

export const sumQuantity = (rows: StockDetailDto[]) =>
  rows.reduce((total, row) => total + row.quantity, 0);

export function pickAdjustLocation(
  details: StockDetailDto[],
  systemDefaultId: string | undefined
): { locationId: string } | { error: string } {
  const places = [...new Set(onHandRows(details).map((row) => row.locationId))];

  if (places.length === 1) return { locationId: places[0] };
  if (places.length > 1) {
    return { error: '위치가 여러 곳이라 여기서 바꿀 수 없어요' };
  }
  if (systemDefaultId) return { locationId: systemDefaultId };

  return { error: '재고를 넣을 위치가 없어요. 관리자에게 문의해 주세요' };
}

export function scanIncrement(barcodes: BarcodeDto[], code: string): number {
  const unit = barcodes.find((row) => row.barcode === code)?.packingUnit;

  return typeof unit === 'number' && Number.isSafeInteger(unit) && unit >= 1
    ? unit
    : 1;
}

export function useRetryKeys() {
  const keys = useRef(new Map<string, string>());

  return {
    keyFor(body: unknown) {
      const content = JSON.stringify(body);
      const key = keys.current.get(content) ?? crypto.randomUUID();

      keys.current.set(content, key);

      return key;
    },
    done(body: unknown) {
      keys.current.delete(JSON.stringify(body));
    },
  };
}
