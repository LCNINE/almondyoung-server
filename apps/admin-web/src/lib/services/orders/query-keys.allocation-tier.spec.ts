import { orderQueryKeys } from './query-keys';

const key = orderQueryKeys.allocationTierPreview;

describe('배정 순위 미리보기 쿼리 키', () => {
  it('항목 id 의 순서가 달라도 같은 키', () => {
    expect(key({ fulfillmentOrderItemIds: ['b', 'a'], tier: 'hold' })).toEqual(
      key({ fulfillmentOrderItemIds: ['a', 'b'], tier: 'hold' })
    );
  });

  it('순위가 다르면 다른 키', () => {
    expect(key({ fulfillmentOrderId: 'fo1', tier: 'priority' })).not.toEqual(
      key({ fulfillmentOrderId: 'fo1', tier: 'low' })
    );
  });

  it('출고주문 id 대상과 항목 id 대상은 다른 키', () => {
    expect(key({ fulfillmentOrderId: 'x', tier: 'low' })).not.toEqual(
      key({ fulfillmentOrderItemIds: ['x'], tier: 'low' })
    );
  });

  it('대상이 null 이면 none 키', () => {
    expect(key(null)).toEqual(['allocation-tier', 'none']);
  });
});
