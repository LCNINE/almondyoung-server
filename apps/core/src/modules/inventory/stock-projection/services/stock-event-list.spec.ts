import { plainToInstance } from 'class-transformer';
import { StockEventListQueryDto } from '../dto/stock-event-list.dto';
import {
  eventTypeOf,
  isEditableStockEvent,
  kstDayRange,
  likePattern,
  StockEventSourceRow,
  toStockEventListRows,
  toStockEventTotals,
  transitionsOf,
} from './stock-event-list';

const WAREHOUSE = '019d0001-0001-7000-a000-00000000000a';

function sourceRow(overrides: Partial<StockEventSourceRow> = {}): StockEventSourceRow {
  return {
    id: 'e1',
    occurredAt: new Date('2026-12-21T01:00:00.000Z'),
    recordedAt: new Date('2026-12-21T02:00:00.000Z'),
    transitionType: 'SHIP',
    quantity: 3,
    direction: 'out',
    reason: null,
    warehouseId: WAREHOUSE,
    warehouseName: '창고 A',
    skuId: 's1',
    skuName: '옵션',
    groupName: null,
    locationCode: 'A-01-01',
    locationName: 'A-01-01',
    actorId: null,
    supplierId: null,
    supplierName: null,
    receiptId: null,
    lineId: null,
    source: null,
    memo: null,
    noteStatus: 'none',
    hasNote: false,
    lastEditId: null,
    unitCost: 1200,
    ...overrides,
  };
}

const withCost = { includeCost: true };
const toRow = (
  overrides: Partial<StockEventSourceRow>,
  options: Parameters<typeof toStockEventListRows>[1] = withCost,
) => toStockEventListRows([sourceRow(overrides)], options)[0];

function warehouseIdFromQuery(warehouseId: string) {
  return plainToInstance(StockEventListQueryDto, { warehouseId, from: '2026-12-21', to: '2026-12-21' }).warehouseId;
}

describe('stock-event-list', () => {
  it('maps transition types to list types', () => {
    expect(eventTypeOf('RECEIVE')).toBe('in');
    expect(eventTypeOf('SHIP')).toBe('out');
    expect(eventTypeOf('ADJUST_UP')).toBe('adjust');
    expect(eventTypeOf('ADJUST_DOWN')).toBe('adjust');
    expect(eventTypeOf('SCRAP')).toBe('adjust');
    expect(eventTypeOf('MOVE')).toBe('move');
    expect(eventTypeOf('MARK_DEFECT')).toBeNull();
  });

  it('treats stock taken out by hand as out, and other adjustments as adjust', () => {
    expect(eventTypeOf('ADJUST_DOWN', '출고')).toBe('out');
    expect(eventTypeOf('ADJUST_DOWN', '출고 · 파손')).toBe('out');
    expect(eventTypeOf('ADJUST_DOWN', '출고 실수 정정')).toBe('adjust');
    expect(eventTypeOf('ADJUST_DOWN', '실사 조정')).toBe('adjust');
    expect(eventTypeOf('ADJUST_UP', '출고')).toBe('adjust');
  });

  it('lists the transition types of a list type, and all mapped ones without a type', () => {
    expect(transitionsOf('adjust')).toEqual(['ADJUST_UP', 'ADJUST_DOWN', 'SCRAP']);
    expect(transitionsOf('in')).toEqual(['RECEIVE']);
    expect(transitionsOf(undefined).sort()).toEqual(['ADJUST_DOWN', 'ADJUST_UP', 'MOVE', 'RECEIVE', 'SCRAP', 'SHIP']);
  });

  it('turns KST calendar days into a half-open UTC range', () => {
    const { start, end } = kstDayRange('2026-12-21', '2026-12-21');

    expect(start.toISOString()).toBe('2026-12-20T15:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-21T15:00:00.000Z');
  });

  it('ends the range at the start of the day after to, across a month', () => {
    const { start, end } = kstDayRange('2026-11-30', '2026-12-31');

    expect(start.toISOString()).toBe('2026-11-29T15:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-31T15:00:00.000Z');
  });

  it('never marks a listed row as cancelled or as a reversal', () => {
    expect(toRow({})).toMatchObject({
      id: 'e1',
      type: 'out',
      quantity: -3,
      occurredAt: '2026-12-21T01:00:00.000Z',
      recordedAt: '2026-12-21T02:00:00.000Z',
      cancelled: false,
      isReversal: false,
    });
  });

  it('signs quantity and amount by the direction, and leaves the amount of a move empty', () => {
    const shown = (['in', 'out', 'move'] as const).map((direction) => toRow({ transitionType: 'MOVE', direction }));

    expect(shown.map(({ direction, quantity, amount }) => [direction, quantity, amount])).toEqual([
      ['in', 3, 3600],
      ['out', -3, -3600],
      ['move', 3, null],
    ]);
  });

  it('gives the direction even when the cost is hidden or unknown', () => {
    const arrived = { transitionType: 'MOVE', direction: 'in' } as const;

    expect(toRow(arrived, { includeCost: false })).toMatchObject({ direction: 'in', quantity: 3 });
    expect(toRow({ ...arrived, unitCost: null })).toMatchObject({ direction: 'in', amount: null });
  });

  it('gives an empty amount without a unit cost, and no cost keys without the permission', () => {
    expect(toRow({ unitCost: null })).toMatchObject({ unitCost: null, amount: null });
    expect(toRow({ unitCost: 0 })).toMatchObject({ unitCost: 0 });

    const hidden = toRow({}, { includeCost: false });

    expect('unitCost' in hidden).toBe(false);
    expect('amount' in hidden).toBe(false);
  });

  it('drops the amounts from the totals without the permission', () => {
    const totals = { inQty: 5, outQty: 2, moveQty: 1, inAmount: 6000, outAmount: 2400 };
    const hidden = toStockEventTotals(totals, false);

    expect(toStockEventTotals(totals, true)).toEqual(totals);
    expect(hidden).toEqual({ inQty: 5, outQty: 2, moveQty: 1 });
    expect('inAmount' in hidden).toBe(false);
    expect('outAmount' in hidden).toBe(false);
  });

  it.each([
    ['입고 회차 줄', { transitionType: 'RECEIVE', lineId: 'l1', reason: null }, true],
    ['회차 줄이 없는 입고', { transitionType: 'RECEIVE', lineId: null, reason: null }, false],
    ['늘린 조정', { transitionType: 'ADJUST_UP', lineId: null, reason: '실사 조정' }, true],
    ['줄인 조정', { transitionType: 'ADJUST_DOWN', lineId: null, reason: null }, true],
    ['출고 창에서 뺀 것', { transitionType: 'ADJUST_DOWN', lineId: null, reason: '출고' }, false],
    ['출고 창에서 사유를 적고 뺀 것', { transitionType: 'ADJUST_DOWN', lineId: null, reason: '출고 · 파손' }, false],
    ['회송', { transitionType: 'ADJUST_DOWN', lineId: null, reason: 'RETURN' }, false],
    ['출고', { transitionType: 'SHIP', lineId: null, reason: null }, false],
    ['적치', { transitionType: 'MOVE', lineId: null, reason: 'putaway_internal_move' }, false],
    ['폐기', { transitionType: 'SCRAP', lineId: null, reason: null }, false],
  ] as const)('%s 의 수정 가능 여부', (_, row, expected) => {
    expect(isEditableStockEvent(row)).toBe(expected);
  });

  it('carries the receipt, note, supplier and place of a row', () => {
    const facts = {
      receiptId: 'r1',
      lineId: 'l1',
      source: 'purchase_order',
      memo: '테스트',
      noteStatus: 'in_progress',
      hasNote: true,
      supplierId: 'p1',
      supplierName: '한국',
      locationCode: 'zone-inbound-default',
      locationName: '입고존',
    } as const;

    expect(toRow(facts)).toMatchObject({ ...facts, editable: true });
    expect(toRow({})).toMatchObject({ receiptId: null, lineId: null, memo: null, source: null, editable: false });
  });

  it('finds wildcard characters as plain letters', () => {
    expect(likePattern(String.raw`50%_a\b`)).toBe(String.raw`%50\%\_a\\b%`);
  });

  it('asks the warehouse in lower case whichever case was sent', () => {
    expect(warehouseIdFromQuery(WAREHOUSE.toUpperCase())).toBe(WAREHOUSE);
  });
});
