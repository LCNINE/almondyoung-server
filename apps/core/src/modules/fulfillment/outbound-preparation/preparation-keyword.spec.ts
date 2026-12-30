import { matchPreparationKeyword, PreparationKeywordFacts } from './preparation-keyword';

const box: PreparationKeywordFacts = {
  orders: [{ displayOrderNo: '3900', channelOrderId: 'order_01ABC' }],
  recipientName: '김가나',
};
const full = (keyword: string) => ({ keyword, searchesRecipient: true });

describe('matchPreparationKeyword', () => {
  it.each(['3900', '#3900', '20261230-3900', ' 3900 ', 'order_01ABC'])('주문번호 %p 로 그 상자를 찾는다', (keyword) => {
    expect(matchPreparationKeyword(full(keyword), box)).toBe(true);
  });

  it('번호 일부로 다른 주문을 끌어오지 않는다', () => {
    expect(matchPreparationKeyword(full('390'), box)).toBe(false);
    expect(
      matchPreparationKeyword(full('3900'), { ...box, orders: [{ displayOrderNo: '13900', channelOrderId: 'x' }] }),
    ).toBe(false);
  });

  it('자사몰 번호가 없는 주문은 화면에 보이는 판매처 번호의 일부로 찾는다', () => {
    const manual = { ...box, orders: [{ displayOrderNo: null, channelOrderId: 'SO-20261229-5YEY39' }] };

    expect(matchPreparationKeyword(full('5yey39'), manual)).toBe(true);
  });

  it('판매처 id 가 앞에 붙은 번호는 보이는 번호로만 찾는다', () => {
    const vendor = { ...box, orders: [{ displayOrderNo: 'V-777', channelOrderId: 'vendor55:V-777' }] };

    expect(matchPreparationKeyword(full('v-77'), vendor)).toBe(true);
    expect(matchPreparationKeyword(full('vendor55'), vendor)).toBe(false);
  });

  it('합포장 상자는 든 주문 중 하나만 맞아도 찾는다', () => {
    const merged = { ...box, orders: [...box.orders, { displayOrderNo: '4100', channelOrderId: 'order_02' }] };

    expect(matchPreparationKeyword(full('4100'), merged)).toBe(true);
  });

  it('받는 분 이름 일부로 찾는다', () => {
    expect(matchPreparationKeyword(full('가나'), box)).toBe(true);
    expect(matchPreparationKeyword(full('다라'), box)).toBe(false);
    expect(matchPreparationKeyword(full('가나'), { ...box, recipientName: null })).toBe(false);
  });

  it('수령인을 볼 수 없으면 이름으로 찾지 않고 주문번호로만 찾는다', () => {
    expect(matchPreparationKeyword({ keyword: '가나', searchesRecipient: false }, box)).toBe(false);
    expect(matchPreparationKeyword({ keyword: '3900', searchesRecipient: false }, box)).toBe(true);
  });
});
