import { parseRelatedOrders } from './related-orders.client';

describe('같은 고객의 다른 주문 응답', () => {
  it('근거와 연락처 비교 불가 사유, 다음 커서를 읽는다', () => {
    expect(
      parseRelatedOrders({
        items: [
          {
            salesOrderId: 'order-b',
            displayOrderNo: null,
            channelOrderId: 'B',
            salesChannel: 'naver',
            orderedAt: '2026-12-29T02:43:21.123456Z',
            totalAmount: 1000,
            phase: 'preparing',
            sameAddress: false,
            matchedBy: 'phone',
          },
        ],
        nextCursor: 'next',
        phoneMatchUnavailable: 'masked',
      })
    ).toMatchObject({
      items: [{ matchedBy: 'phone' }],
      nextCursor: 'next',
      phoneMatchUnavailable: 'masked',
    });
  });

  it('응답 모양이 틀리면 빈 목록으로 취급하지 않는다', () => {
    expect(() => parseRelatedOrders({ items: [] })).toThrow();
  });
});
