import { describe, expect, it } from 'vitest';
import { arrivalItems, hasPriorArrival, type ParcelCounts } from './parcel';
import { item, view } from './fixtures';

describe('arrivalItems / hasPriorArrival', () => {
  it('0 은 뺀다', () => {
    const counts: ParcelCounts = new Map([
      ['A', 1],
      ['B', 0],
    ]);
    expect(arrivalItems(counts)).toEqual([
      { customerReturnItemId: 'A', quantity: 1 },
    ]);
  });
  it('어느 항목이든 도착 > 0 이면 true', () => {
    expect(hasPriorArrival(view([item()]))).toBe(false);
    expect(
      hasPriorArrival(view([item(), item({ id: 'x', arrivedQty: 1 })]))
    ).toBe(true);
  });
});
