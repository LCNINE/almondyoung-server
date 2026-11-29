import { fulfillmentOrderItemIdsOf, SettlePlan } from './allocation-settler';

describe('맞추기 차이에서 잠글 출고주문 항목', () => {
  it('바뀔 줄과 떠돌이가 붙은 줄의 항목을 중복 없이 정렬해 낸다', () => {
    const line = (lineId: string, fulfillmentOrderItemId: string) => ({
      lineId,
      shipmentId: 's',
      fulfillmentOrderItemId,
      skuId: 'k',
      warehouseId: 'w',
      fromQty: 1,
      toQty: 0,
      rows: [],
    });
    const plan: SettlePlan = {
      lines: [line('l1', 'item-c'), line('l2', 'item-a')],
      strays: [
        {
          reservationId: 'r',
          lineId: 'l3',
          shipmentId: 's2',
          fulfillmentOrderItemId: 'item-c',
          skuId: 'k',
          warehouseId: 'w',
          qty: 1,
        },
      ],
    };

    expect(fulfillmentOrderItemIdsOf(plan)).toEqual(['item-a', 'item-c']);
  });

  it('차이가 없으면 빈 목록이다', () => {
    expect(fulfillmentOrderItemIdsOf({ lines: [], strays: [] })).toEqual([]);
  });
});
