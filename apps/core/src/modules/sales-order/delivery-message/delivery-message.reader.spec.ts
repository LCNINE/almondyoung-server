import { BadRequestError } from '@app/shared';
import {
  assembleDeliveryMessageItems,
  DeliveryMessageOrderRow,
  deliveryMessagePeriod,
} from './delivery-message.reader';

describe('deliveryMessagePeriod', () => {
  it('KST 양끝 날짜를 포함한다', () => {
    const period = deliveryMessagePeriod('2026-11-24', '2026-11-30');

    expect(period.start.toISOString()).toBe('2026-11-23T15:00:00.000Z');
    expect(period.end.toISOString()).toBe('2026-11-30T15:00:00.000Z');
  });

  it('92일까지 받는다', () => {
    expect(() => deliveryMessagePeriod('2026-08-31', '2026-11-30')).not.toThrow();
    expect(() => deliveryMessagePeriod('2026-08-30', '2026-11-30')).toThrow(BadRequestError);
  });

  it('뒤집힌 기간은 거절한다', () => {
    expect(() => deliveryMessagePeriod('2026-11-30', '2026-11-29')).toThrow(BadRequestError);
  });
});

describe('assembleDeliveryMessageItems', () => {
  const order: DeliveryMessageOrderRow = {
    salesOrderId: 'so-1',
    displayOrderNo: '3900',
    channelOrderId: 'order_01J',
    salesChannel: 'medusa',
    orderDate: new Date('2026-11-30T00:00:00Z'),
    customerName: '주문자',
    recipientName: '받는분',
    note: ' 빨리 공동현관 1234 ',
  };

  it('줄을 모으고 공동현관 비밀번호를 가린다', () => {
    const items = assembleDeliveryMessageItems(
      [order],
      [
        { salesOrderId: 'so-1', productName: '첫 상품', quantity: 2 },
        { salesOrderId: 'so-1', productName: '둘째 상품', quantity: 3 },
        { salesOrderId: 'so-2', productName: '남의 상품', quantity: 9 },
      ],
    );

    expect(items).toEqual([
      {
        salesOrderId: 'so-1',
        orderNo: '3900',
        salesChannel: 'medusa',
        orderDate: order.orderDate,
        customerName: '주문자',
        recipientName: '받는분',
        firstProductName: '첫 상품',
        productCount: 2,
        totalQty: 5,
        note: '빨리 공동현관 (비밀번호 있음)',
        entranceHidden: true,
      },
    ]);
  });

  it('화면 주문번호가 없으면 채널 주문번호, 줄이 없으면 상품 없음', () => {
    const [item] = assembleDeliveryMessageItems([{ ...order, displayOrderNo: null }], []);

    expect(item).toMatchObject({ orderNo: 'order_01J', firstProductName: null, productCount: 0, totalQty: 0 });
  });
});
