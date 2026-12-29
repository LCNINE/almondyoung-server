import { BadRequestError, ConflictError } from '@app/shared';
import { assertReceivable, unrecordedArrivals } from './customer-return-arrival';

const CHANGED = '그사이 도착 수량이 바뀌었습니다. 다시 확인해 주세요.';

describe('unrecordedArrivals', () => {
  const recorded = [{ idempotencyKey: 'k1:item-1', customerReturnItemId: 'item-1', quantity: 2 }];

  it('같은 키·항목·수량은 빼고, 처음 보는 키만 남긴다', () => {
    const items = [
      { customerReturnItemId: 'item-1', quantity: 2 },
      { customerReturnItemId: 'item-2', quantity: 1 },
    ];

    expect(unrecordedArrivals('k1', items, recorded)).toEqual([items[1]]);
  });

  it('같은 키인데 수량이 다르면 거절한다', () => {
    expect(() => unrecordedArrivals('k1', [{ customerReturnItemId: 'item-1', quantity: 1 }], recorded)).toThrow(
      ConflictError,
    );
  });
});

describe('assertReceivable', () => {
  const state = { expectedQty: 4, arrivedQty: 2, missingClosed: false };
  const item = { customerReturnItemId: 'item-1', quantity: 2 };

  it('화면이 알던 도착 수량이 지금과 다르면 기대 수량 안이어도 거절한다', () => {
    expect(() => assertReceivable({ ...item, knownArrivedQty: 0 }, state)).toThrow(new ConflictError(CHANGED));
  });

  it('기대 수량을 넘을 때도 도착 수량이 바뀐 것부터 알린다', () => {
    expect(() => assertReceivable({ ...item, quantity: 4, knownArrivedQty: 0 }, state)).toThrow(CHANGED);
  });

  it('알던 수량이 같거나 보내지 않으면 받는다', () => {
    expect(() => assertReceivable({ ...item, knownArrivedQty: 2 }, state)).not.toThrow();
    expect(() => assertReceivable(item, state)).not.toThrow();
  });

  it('기대 수량을 넘거나 미도착으로 닫혔으면 받지 않는다', () => {
    expect(() => assertReceivable({ ...item, quantity: 3 }, state)).toThrow(BadRequestError);
    expect(() => assertReceivable(item, { ...state, missingClosed: true })).toThrow('미도착으로 닫은 반품입니다');
  });
});
