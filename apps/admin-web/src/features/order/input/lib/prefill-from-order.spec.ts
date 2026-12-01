import type { SalesOrderDto } from '@/lib/types/dto/orders';
import { prefillOf } from './prefill-from-order';

const order = (over: Record<string, unknown>) =>
  ({
    channelOrderId: 'order_1',
    displayOrderNo: '7846',
    customerId: '019d0001-0000-4000-8000-000000000001',
    customerName: '홍예시',
    customerPhone: '01000000000',
    customerEmail: null,
    ...over,
  }) as unknown as SalesOrderDto;

describe('prefillOf', () => {
  const address = {
    recipientName: '받는이',
    phone: '0100',
    postalCode: '01234',
    roadAddress: '예시로 1',
    detailAddress: '2호',
  };

  it('객체와 글자로 온 배송지를 모두 읽는다', () => {
    const expected = {
      name: '받는이',
      phone: '0100',
      zip: '01234',
      addr1: '예시로 1',
      addr2: '2호',
      msg: '',
      customsCode: '',
    };

    expect(prefillOf(order({ shippingAddress: address })).recipient).toEqual(
      expected
    );
    expect(
      prefillOf(order({ shippingAddress: JSON.stringify(address) })).recipient
    ).toEqual(expected);
  });

  it('회원 번호가 아닌 값과 깨진 배송지는 비운다', () => {
    const out = prefillOf(
      order({ customerId: 'cus_1', shippingAddress: '서울' })
    );

    expect(out.customerId).toBeUndefined();
    expect(out.recipient.addr1).toBe('');
  });

  it('누른 줄의 상품·수량·금액만 가져온다', () => {
    const lines = [
      {
        id: 'a',
        variantId: 'va',
        productName: '상품 A',
        quantity: 2,
        totalPrice: 900,
      },
      {
        id: 'b',
        variantId: 'vb',
        productName: '상품 B',
        quantity: 3,
        unitPrice: 100,
      },
    ];

    expect(prefillOf(order({ lines }), 'a').line).toEqual({
      variantId: 'va',
      name: '상품 A',
      quantity: 2,
      amount: 900,
    });
    expect(prefillOf(order({ lines }), 'b').line?.amount).toBe(300);
    expect(prefillOf(order({ lines }), 'c').line).toBeUndefined();
  });
});
