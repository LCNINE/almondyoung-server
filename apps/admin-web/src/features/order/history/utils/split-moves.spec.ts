import { splitMovesOf } from './split-moves';

const line = (id: string, qty: number) => ({
  shipmentLineId: id,
  lineVersion: 2,
  salesOrderLineId: 'so',
  skuId: 'sku',
  qty,
  reservedQty: 0,
  allocationTier: null,
});

describe('splitMovesOf', () => {
  it('0 보다 큰 줄만 보낸다', () => {
    expect(
      splitMovesOf([line('a', 3), line('b', 2)], { a: '1', b: '0' }, 5)
    ).toEqual({
      moves: [{ shipmentLineId: 'a', expectedLineVersion: 2, qty: 1 }],
    });
  });

  it('상자를 비우거나 수량을 넘거나 입력이 없으면 거절한다', () => {
    expect(splitMovesOf([line('a', 3)], { a: '3' }, 3)).toHaveProperty('error');
    expect(splitMovesOf([line('a', 3)], { a: '4' }, 9)).toHaveProperty('error');
    expect(splitMovesOf([line('a', 3)], { a: '1.5' }, 9)).toHaveProperty(
      'error'
    );
    expect(splitMovesOf([line('a', 3)], {}, 9)).toHaveProperty('error');
  });

  it('상자에 다른 상품이 남으면 한 줄 전부를 옮길 수 있다', () => {
    expect(splitMovesOf([line('a', 3)], { a: '3' }, 4)).toHaveProperty('moves');
  });
});
