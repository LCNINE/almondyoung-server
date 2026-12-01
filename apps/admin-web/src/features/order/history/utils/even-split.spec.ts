import { evenUnits, unitMoves } from './even-split';

describe('주문 나누기', () => {
  it('남는 수량은 앞 상자부터 준다', () => {
    expect(evenUnits(10, 3)).toEqual([4, 3, 3]);
    expect(evenUnits(4, 2)).toEqual([2, 2]);
  });

  it('세트는 구성 수량대로 옮기고 안 맞으면 거절한다', () => {
    const line = (qty: number) => ({
      shipmentLineId: 's',
      lineVersion: 2,
      qty,
    });

    expect(unitMoves([line(6)], 3, 1)).toEqual([
      { shipmentLineId: 's', expectedLineVersion: 2, qty: 2 },
    ]);
    expect(unitMoves([line(5)], 3, 1)).toBeNull();
    expect(unitMoves([], 3, 1)).toBeNull();
  });
});
