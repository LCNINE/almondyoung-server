import { BadRequestError } from '@app/shared';
import { planInspection } from './purchase-order-inspection.rules';

describe('planInspection', () => {
  it('예정과 같으면 전부 받고 차이가 없다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 20, countedQty: 20 }])).toEqual({
      receive: [{ skuId: 'a', quantity: 20 }],
      extra: [],
      discrepancies: [],
    });
  });

  it('차이가 없는 품목의 사유는 무시한다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 20, countedQty: 20, reason: 'later' }]).discrepancies).toEqual(
      [],
    );
  });

  it('부족하면 센 만큼 받고 부족분을 기록한다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 12, countedQty: 10, reason: 'not_arrived' }])).toEqual({
      receive: [{ skuId: 'a', quantity: 10 }],
      extra: [],
      discrepancies: [{ skuId: 'a', kind: 'short', reason: 'not_arrived', quantity: 2 }],
    });
  });

  it('0개로 세면 받지 않고 전부 부족으로 기록한다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 12, countedQty: 0, reason: 'later' }])).toEqual({
      receive: [],
      extra: [],
      discrepancies: [{ skuId: 'a', kind: 'short', reason: 'later', quantity: 12 }],
    });
  });

  it('더 왔어요는 남은 수량까지 받고 넘는 분을 발주 외로 받는다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 12, countedQty: 15, reason: 'extra' }])).toEqual({
      receive: [{ skuId: 'a', quantity: 12 }],
      extra: [{ skuId: 'a', quantity: 3 }],
      discrepancies: [{ skuId: 'a', kind: 'over', reason: 'extra', quantity: 3 }],
    });
  });

  it('다른 상품은 넘는 분을 받지 않는다', () => {
    expect(planInspection([{ skuId: 'a', outstanding: 12, countedQty: 15, reason: 'wrong_item' }])).toEqual({
      receive: [{ skuId: 'a', quantity: 12 }],
      extra: [],
      discrepancies: [{ skuId: 'a', kind: 'over', reason: 'wrong_item', quantity: 3 }],
    });
  });

  it.each([
    ['부족인데 사유가 없다', { outstanding: 12, countedQty: 10 }],
    ['부족인데 초과 사유다', { outstanding: 12, countedQty: 10, reason: 'extra' as const }],
    ['초과인데 부족 사유다', { outstanding: 12, countedQty: 15, reason: 'damaged' as const }],
    ['초과인데 사유가 없다', { outstanding: 12, countedQty: 15 }],
  ])('%s → 다시 확인하라고 거절한다', (_, line) => {
    const run = () => planInspection([{ skuId: 'sku-x', ...line }]);

    expect(run).toThrow(BadRequestError);
    expect(run).toThrow('남은 수량이 바뀌었거나 사유가 없어요. 다시 확인해 주세요: sku-x');
  });

  it('음수 수량은 거절한다', () => {
    expect(() => planInspection([{ skuId: 'a', outstanding: 12, countedQty: -1 }])).toThrow(
      new BadRequestError('수량은 0 이상이어야 합니다'),
    );
  });
});
