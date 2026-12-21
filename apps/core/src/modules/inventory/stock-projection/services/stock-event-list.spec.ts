import { eventTypeOf, kstDayRange, signedQuantity, transitionsOf } from './stock-event-list';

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
});
