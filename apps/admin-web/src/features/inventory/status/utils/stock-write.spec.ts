/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'node:crypto';
import { renderHook } from '@testing-library/react';
import { CustomError } from '@/lib/api/customError';
import {
  adjustReasonText,
  keyRejected,
  maybeApplied,
  NOT_A_QUANTITY,
  pickAdjustLocation,
  quantityProblem,
  SCANNED_INTO_QTY,
  scanIncrement,
  scannedIntoQty,
  StockError,
  stockErrorText,
  useRetryKeys,
} from './stock-write';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const row = (locationId: string, quantity: number, stockState = 'ON_HAND') => ({
  locationId,
  locationCode: locationId,
  locationName: locationId,
  stockState,
  quantity,
});

const failure = (statusCode: number, response?: unknown) =>
  new CustomError({ message: '실패', statusCode, response });

describe('adjustReasonText', () => {
  it('사유와 메모를 잇고 메모가 비면 사유까지만 적는다', () => {
    expect(adjustReasonText('파손', '뚜껑 깨짐')).toBe(
      '재고조정 · 파손 · 뚜껑 깨짐'
    );
    expect(adjustReasonText('파손', '  ')).toBe('재고조정 · 파손');
  });
});

describe('pickAdjustLocation', () => {
  it('정상 재고가 한 곳이면 그곳이다', () => {
    expect(
      pickAdjustLocation(
        [row('a', 3), row('b', 0), row('c', 2, 'DEFECTIVE')],
        'base'
      )
    ).toEqual({ locationId: 'a' });
  });

  it('두 곳이면 바꾸지 않는다', () => {
    expect(pickAdjustLocation([row('a', 3), row('b', 1)], 'base')).toEqual({
      error: '위치가 여러 곳이라 여기서 바꿀 수 없어요',
    });
  });

  it('없으면 입고기본존이고 그것도 없으면 알린다', () => {
    expect(pickAdjustLocation([row('a', 0)], 'base')).toEqual({
      locationId: 'base',
    });
    expect(pickAdjustLocation([], undefined)).toEqual({
      error: '재고를 넣을 위치가 없어요. 관리자에게 문의해 주세요',
    });
  });
});

it('숫자가 아닌 글자가 섞이면 수량으로 보지 않는다', () => {
  expect(quantityProblem(['', '12'])).toBeNull();
  expect(quantityProblem(['1', 'P12345'])).toBe(NOT_A_QUANTITY);
  expect(quantityProblem(['P1234567'])).toBe(NOT_A_QUANTITY);
  expect(quantityProblem(['12345678'])).toBe(SCANNED_INTO_QTY);
});

it('8자리부터 바코드가 찍힌 것으로 본다', () => {
  expect(scannedIntoQty('1234567')).toBe(false);
  expect(scannedIntoQty('12345678')).toBe(true);
});

it('재고가 바뀐 거절과 화면 문구는 그대로 보여 준다', () => {
  expect(
    stockErrorText(
      failure(409, { code: 'STOCK_QUANTITY_CHANGED', message: '바뀜' })
    )
  ).toBe('그 사이 재고가 바뀌었어요. 창을 닫고 다시 열어 주세요');
  expect(
    stockErrorText(failure(409, { code: 'INBOUND_ORIGIN_STOCK_PROTECTED' }))
  ).toBe('아직 적치하지 않은 입고 수량은 줄일 수 없어요. 먼저 적치해 주세요');
  expect(stockErrorText(failure(409, { code: 'BATCH_CONTROLLED_STOCK' }))).toBe(
    '출고 작업에 잡혀 있는 수량은 줄일 수 없어요'
  );
  expect(
    stockErrorText(failure(409, { code: 'INBOUND_ORIGIN_STOCK_INCONSISTENT' }))
  ).toBe(
    '입고 대기·출고 작업 수량이 현재재고와 맞지 않아요. 관리자에게 문의해 주세요'
  );
  expect(stockErrorText(new StockError('문구'))).toBe('문구');
});

it('같은 내용은 같은 키, 끝나면 새 키를 준다', () => {
  const { result } = renderHook(() => useRetryKeys());
  const first = result.current.keyFor({ a: 1 });

  expect(result.current.keyFor({ a: 1 })).toBe(first);
  expect(result.current.keyFor({ a: 2 })).not.toBe(first);

  result.current.done({ a: 1 });
  expect(result.current.keyFor({ a: 1 })).not.toBe(first);
});

it('응답을 못 받았으면 반영됐을 수 있다고 본다', () => {
  expect(maybeApplied(failure(500), false)).toBe(true);
  expect(maybeApplied(failure(504), false)).toBe(true);
  expect(maybeApplied(failure(408), false)).toBe(true);
  expect(maybeApplied(failure(401), false)).toBe(true);
  expect(maybeApplied(failure(429), false)).toBe(true);
  expect(maybeApplied(new Error('끊김'), false)).toBe(true);
  expect(maybeApplied(failure(403), false)).toBe(false);
  expect(maybeApplied(failure(400), true)).toBe(false);
  expect(maybeApplied(failure(403), true)).toBe(true);
  expect(
    maybeApplied(failure(409, { code: 'STOCK_QUANTITY_CHANGED' }), true)
  ).toBe(false);
});

it.each([
  'STOCK_QUANTITY_CHANGED',
  'OPERATION_ABANDONED',
  'RECENT_SAME_STOCK_CHANGE',
  'BATCH_CONTROLLED_STOCK',
  'INBOUND_ORIGIN_STOCK_PROTECTED',
  'INBOUND_ORIGIN_STOCK_INCONSISTENT',
])('%s 는 결과를 모르던 요청이어도 반영되지 않은 것이 확정이다', (code) => {
  expect(maybeApplied(failure(409, { code }), true)).toBe(false);
  expect(keyRejected(failure(409, { code }))).toBe(true);
});

it.each([
  undefined,
  'CONFLICT',
  'Conflict',
  'OPERATION_IN_PROGRESS',
  'OPERATION_PAYLOAD_MISMATCH',
  'STOCK_ALLOCATION_BUSY',
  'DEADLOCK_RETRY',
])('409 %s 는 미확정을 지키고 첫 요청이어도 키를 버리지 않는다', (code) => {
  expect(maybeApplied(failure(409, { code }), true)).toBe(true);
  expect(maybeApplied(failure(409, { code }), false)).toBe(false);
  expect(keyRejected(failure(409, { code }))).toBe(false);
});

it('서버가 기억하는 거절이면 키를 버리고 나머지는 지킨다', () => {
  for (const status of [400, 404, 422]) {
    expect(keyRejected(failure(status))).toBe(true);
  }

  for (const status of [401, 403, 408, 429, 500]) {
    expect(keyRejected(failure(status))).toBe(false);
  }

  expect(keyRejected(new StockError('보내지 않음'))).toBe(false);
});

it('바코드마다 정해진 포장단위만큼 센다', () => {
  const barcodes = [
    { id: '1', barcode: 'BOX', isPrimary: false, packingUnit: 20 },
    { id: '2', barcode: 'ONE', isPrimary: true, packingUnit: null },
    { id: '3', barcode: 'BAD', isPrimary: false, packingUnit: 0 },
  ];

  expect(scanIncrement(barcodes, 'BOX')).toBe(20);
  expect(scanIncrement(barcodes, 'ONE')).toBe(1);
  expect(scanIncrement(barcodes, 'BAD')).toBe(1);
  expect(scanIncrement(barcodes, '없음')).toBe(1);
});
