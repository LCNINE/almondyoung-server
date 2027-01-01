import { matchWaybillItems, partialShipmentOf, type MatchableOrderLine } from './sellmate-waybill-items.rules';

const line = (id: string, productName: string, optionNames: string[][] = []): MatchableOrderLine => ({
  id,
  productName,
  optionNames,
});
const item = (productName: string, option = '단일옵션', quantity = 1) => ({ productName, option, quantity });

describe('matchWaybillItems', () => {
  it('상품명이 주문에 하나뿐이면 옵션 문구가 달라도 맞춘다', () => {
    const matched = matchWaybillItems([item('펜  머신', '단일옵션', 2)], [line('a', '펜 머신', [['블랙']])]);

    expect(matched).toEqual(new Map([['a', 2]]));
  });

  it('같은 상품은 옵션으로 가른다. 옵션 순서는 보지 않는다', () => {
    const lines = [
      line('a', '속눈썹', [['0.10'], ['10mm']]),
      line('b', '속눈썹', [['0.10'], ['11mm']]),
      line('c', '속눈썹', [['0.10'], ['1mm']]),
    ];

    expect(matchWaybillItems([item('속눈썹', '11mm / 0.10')], lines)).toEqual(new Map([['b', 1]]));
  });

  it('옵션 이름이 바뀐 상품은 옛 이름과 새 이름 어느 쪽으로도 맞춘다', () => {
    const lines = [line('a', '색소', [['블랙', '딥 블랙']]), line('b', '색소', [['브라운']])];

    expect(matchWaybillItems([item('색소', '딥 블랙')], lines)).toEqual(new Map([['a', 1]]));
    expect(matchWaybillItems([item('색소', '블랙')], lines)).toEqual(new Map([['a', 1]]));
  });

  it('하나라도 못 맞추거나 두 줄에 걸리면 전부 모르는 것으로 둔다', () => {
    const lines = [line('a', '색소', [['블랙']]), line('b', '색소', [['블랙']]), line('c', '머신')];

    expect(matchWaybillItems([item('머신'), item('없는 상품')], lines)).toBeNull();
    expect(matchWaybillItems([item('색소', '블랙')], lines)).toBeNull();
    expect(matchWaybillItems([], lines)).toBeNull();
  });

  it('주문에 없는 사은품 줄은 빼고 맞춘다', () => {
    expect(matchWaybillItems([item('머신'), item('[사은품] 브러쉬')], [line('c', '머신')])).toEqual(
      new Map([['c', 1]]),
    );
    expect(matchWaybillItems([item('[사은품] 브러쉬')], [line('c', '머신')])).toBeNull();
  });
});

describe('partialShipmentOf', () => {
  const lines = [
    { id: 'a', channelOrderItemId: 'item-a', remaining: 2 },
    { id: 'b', channelOrderItemId: 'item-b', remaining: 1 },
    { id: 'canceled', channelOrderItemId: 'item-c', remaining: 0 },
  ];
  const parcel = (...items: Array<[string, number]>) => ({
    items: items.map(([salesOrderLineId, quantity]) => ({ salesOrderLineId, quantity })),
  });

  it('덜 나갔으면 상품별 보낸 수량을 낸다', () => {
    expect(partialShipmentOf(lines, [parcel(['a', 1])])).toEqual([
      { channelOrderItemId: 'item-a', orderedQuantity: 2, shippedQuantity: 1 },
      { channelOrderItemId: 'item-b', orderedQuantity: 1, shippedQuantity: 0 },
    ]);
  });

  it('송장 여러 개를 더해 전부 나갔으면 null. 취소한 상품은 세지 않는다', () => {
    expect(partialShipmentOf(lines, [parcel(['a', 1]), parcel(['a', 1], ['b', 1])])).toBeNull();
  });

  it('담긴 상품을 모르는 송장이 섞이면 null', () => {
    expect(partialShipmentOf(lines, [parcel(['a', 1]), parcel()])).toBeNull();
    expect(partialShipmentOf(lines, [])).toBeNull();
  });
});
