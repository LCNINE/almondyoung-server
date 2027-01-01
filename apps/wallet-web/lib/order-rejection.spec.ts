import { orderRejectionText } from './order-rejection';

describe('orderRejectionText', () => {
  it('주문이 거절된 결제면 이유를 낸다', () => {
    expect(orderRejectionText({ orderRejection: 'OUT_OF_STOCK' })).toContain('재고');
  });

  it('고객 취소·만료에는 이유가 없다', () => {
    expect(orderRejectionText({ orderName: '아몬드' })).toBeNull();
    expect(orderRejectionText(undefined)).toBeNull();
  });

  it('모르는 이유도 안내 문장을 낸다', () => {
    expect(orderRejectionText({ orderRejection: 'SOMETHING_NEW' })).toBeTruthy();
  });
});
