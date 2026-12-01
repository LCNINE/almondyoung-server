import { buildManualOrder, generateAddedOrderNo } from '../lib/manual-order';
import {
  appendPicks,
  itemOfLine,
  manualLinesOf,
  newItem,
  withAmount,
  withPick,
  withQuantity,
} from './items';

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const pick = (variantId: string, price: number | null = 100) => ({
  variantId,
  name: `상품 ${variantId[0]}`,
  optionText: '빨강',
  price,
});
const prefilled = () =>
  itemOfLine(
    { variantId: V1, name: '상품 1', quantity: 2, amount: 300 },
    '빨강'
  );

describe('추가주문 상품 칸', () => {
  it('수량을 바꾸면 금액을 다시 계산하고, 손으로 적은 금액은 그대로 둔다', () => {
    expect(withQuantity(prefilled(), '4').amount).toBe('600');
    expect(withQuantity(withAmount(prefilled(), '1,000'), '4').amount).toBe(
      '1000'
    );
  });

  it('상품을 고르면 빈 수량은 1로 두고 금액을 채운다', () => {
    expect(withPick(newItem(), pick(V1))).toMatchObject({
      quantity: '1',
      amount: '100',
    });
    expect(withPick(prefilled(), pick(V2))).toMatchObject({
      quantity: '2',
      amount: '200',
    });
    expect(withPick(prefilled(), pick(V2, null))).toMatchObject({
      amount: '',
      unitPrice: null,
    });
  });

  it('여러 개를 담을 때 있는 품목은 건너뛰고 빈 칸부터 채운다', () => {
    const items = appendPicks([prefilled(), newItem()], [pick(V1), pick(V2)]);

    expect(items.map((item) => item.variantId)).toEqual([V1, V2]);
  });

  it('빈 칸은 빼고, 나눠떨어지지 않는 금액도 줄 금액은 그대로 보낸다', () => {
    const lines = manualLinesOf([withAmount(prefilled(), '301'), newItem()]);
    const built = buildManualOrder({
      orderNo: 'A-1',
      recipient: {
        name: '받는 분',
        phone: '0100',
        postalCode: '00000',
        roadAddress: '도로명 1',
        detailAddress: '없음',
        personalCustomsCode: 'P123',
      },
      lines,
      orderDate: '2026-12-01',
    });

    expect(built.payload).toMatchObject({
      lines: [
        {
          productName: '상품 1 / 빨강',
          quantity: 2,
          unitPrice: 150,
          totalPrice: 301,
        },
      ],
      totalAmount: 301,
      orderDate: '2026-12-01T00:00:00+09:00',
      shippingAddress: { personalCustomsCode: 'P123' },
    });
  });

  it('금액을 비우거나 상품 없이 수량만 적은 칸은 저장하지 않는다', () => {
    const recipient = {
      name: '받는 분',
      phone: '0100',
      postalCode: '00000',
      roadAddress: '도로명 1',
      detailAddress: '없음',
    };
    const save = (item: ReturnType<typeof newItem>) =>
      buildManualOrder({
        orderNo: 'A-1',
        recipient,
        lines: manualLinesOf([item]),
      }).payload;

    expect(save(withAmount(prefilled(), ''))).toBeNull();
    expect(save(withQuantity(newItem(), '3'))).toBeNull();
  });

  it('DB 칸에 안 들어가는 수량과 금액은 저장하지 않는다', () => {
    const recipient = {
      name: '받는 분',
      phone: '0100',
      postalCode: '00000',
      roadAddress: '도로명 1',
      detailAddress: '없음',
    };
    const save = (...items: ReturnType<typeof newItem>[]) =>
      buildManualOrder({
        orderNo: 'A-1',
        recipient,
        lines: manualLinesOf(items),
      }).payload;
    const max = withAmount(prefilled(), '2147483647');

    expect(save(max)).not.toBeNull();
    expect(save(max, withAmount(prefilled(), '1'))).toBeNull();
    expect(save(withAmount(prefilled(), '2147483648'))).toBeNull();
    expect(
      save(withAmount(withQuantity(prefilled(), '2147483648'), '1'))
    ).toBeNull();
  });

  it('추가 주문번호에 원래 번호가 들어간다', () => {
    expect(generateAddedOrderNo('7846', () => 0)).toBe('추가-7846-AAAA');
    expect(generateAddedOrderNo('추가-7846-HDL3', () => 0)).toBe(
      '추가-7846-AAAA'
    );
  });
});
