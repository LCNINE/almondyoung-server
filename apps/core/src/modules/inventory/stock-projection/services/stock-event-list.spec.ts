import { plainToInstance } from 'class-transformer';
import { StockEventListQueryDto } from '../dto/stock-event-list.dto';
import {
  eventTypeOf,
  kstDayRange,
  signedQuantity,
  StockEventSourceRow,
  toStockEventListRows,
  transitionsOf,
} from './stock-event-list';

const WAREHOUSE = '019d0001-0001-7000-a000-00000000000a';

function sourceRow(overrides: Partial<StockEventSourceRow> = {}): StockEventSourceRow {
  return {
    id: 'e1',
    occurredAt: new Date('2026-12-21T01:00:00.000Z'),
    transitionType: 'SHIP',
    quantity: 3,
    fromWarehouseId: WAREHOUSE,
    toWarehouseId: null,
    reason: null,
    voidedByEventId: null,
    reversalOfEventId: null,
    skuId: 's1',
    skuName: '옵션',
    groupName: null,
    locationCode: 'A-01-01',
    locationName: 'A-01-01',
    actorId: null,
    ...overrides,
  };
}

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

  it('signs the quantity by whether it entered or left the warehouse', () => {
    expect(
      signedQuantity({
        transitionType: 'SHIP',
        quantity: 3,
        fromWarehouseId: 'w',
        toWarehouseId: null,
        warehouseId: 'w',
      }),
    ).toBe(-3);
    expect(
      signedQuantity({
        transitionType: 'RECEIVE',
        quantity: 3,
        fromWarehouseId: null,
        toWarehouseId: 'w',
        warehouseId: 'w',
      }),
    ).toBe(3);
    expect(
      signedQuantity({
        transitionType: 'ADJUST_DOWN',
        quantity: 3,
        fromWarehouseId: 'w',
        toWarehouseId: null,
        warehouseId: 'w',
      }),
    ).toBe(-3);
    expect(
      signedQuantity({
        transitionType: 'MOVE',
        quantity: 3,
        fromWarehouseId: 'w',
        toWarehouseId: 'w',
        warehouseId: 'w',
      }),
    ).toBe(3);
  });

  it('signs a move between warehouses from the side of the asked warehouse', () => {
    expect(
      signedQuantity({
        transitionType: 'MOVE',
        quantity: 2,
        fromWarehouseId: 'w',
        toWarehouseId: 'x',
        warehouseId: 'w',
      }),
    ).toBe(-2);
    expect(
      signedQuantity({
        transitionType: 'MOVE',
        quantity: 2,
        fromWarehouseId: 'x',
        toWarehouseId: 'w',
        warehouseId: 'w',
      }),
    ).toBe(2);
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

  it('marks a voided row as cancelled and a reversal row as a reversal', () => {
    const rows = toStockEventListRows(
      [
        sourceRow({ id: 'normal' }),
        sourceRow({ id: 'voided', voidedByEventId: 'reversal' }),
        sourceRow({
          id: 'reversal',
          transitionType: 'RECEIVE',
          fromWarehouseId: null,
          toWarehouseId: WAREHOUSE,
          reversalOfEventId: 'voided',
        }),
      ],
      WAREHOUSE,
    );

    expect(
      rows.map(({ id, type, quantity, cancelled, isReversal }) => ({ id, type, quantity, cancelled, isReversal })),
    ).toEqual([
      { id: 'normal', type: 'out', quantity: -3, cancelled: false, isReversal: false },
      { id: 'voided', type: 'out', quantity: -3, cancelled: true, isReversal: false },
      { id: 'reversal', type: 'in', quantity: 3, cancelled: false, isReversal: true },
    ]);
    expect(rows[0].occurredAt).toBe('2026-12-21T01:00:00.000Z');
  });

  it('marks a row as cancelled when a reversal points at it even if the row itself was never voided', () => {
    const rows = toStockEventListRows(
      [sourceRow({ id: 'reversed' }), sourceRow({ id: 'kept' })],
      WAREHOUSE,
      new Set(['reversed']),
    );

    expect(rows.map(({ id, cancelled }) => ({ id, cancelled }))).toEqual([
      { id: 'reversed', cancelled: true },
      { id: 'kept', cancelled: false },
    ]);
  });

  it('carries the receipt, line and memo that made a row, and null for other rows', () => {
    const rows = toStockEventListRows(
      [sourceRow({ id: 'received', transitionType: 'RECEIVE' }), sourceRow({ id: 'shipped' })],
      WAREHOUSE,
      new Set(),
      new Map([['received', { receiptId: 'r1', lineId: 'l1', memo: '테스트' }]]),
    );

    expect(rows.map(({ id, receiptId, lineId, memo }) => ({ id, receiptId, lineId, memo }))).toEqual([
      { id: 'received', receiptId: 'r1', lineId: 'l1', memo: '테스트' },
      { id: 'shipped', receiptId: null, lineId: null, memo: null },
    ]);
  });

  it('carries the place name of a row next to its location code', () => {
    const rows = toStockEventListRows(
      [sourceRow({ locationCode: 'zone-inbound-default', locationName: '입고존' })],
      WAREHOUSE,
    );

    expect(rows.map(({ locationCode, locationName }) => ({ locationCode, locationName }))).toEqual([
      { locationCode: 'zone-inbound-default', locationName: '입고존' },
    ]);
  });

  it('gives the same signs whether the warehouse id was asked in upper or lower case', () => {
    const shipped = [
      sourceRow(),
      sourceRow({ id: 'in', transitionType: 'RECEIVE', fromWarehouseId: null, toWarehouseId: WAREHOUSE }),
    ];
    const upper = toStockEventListRows(shipped, warehouseIdFromQuery(WAREHOUSE.toUpperCase()));
    const lower = toStockEventListRows(shipped, warehouseIdFromQuery(WAREHOUSE));

    expect(upper.map((row) => row.quantity)).toEqual([-3, 3]);
    expect(lower.map((row) => row.quantity)).toEqual([-3, 3]);
  });
});
