import {
  isVendorOrderId,
  orderNoLabel,
  readableOrderNo,
  shownChannelOrderNo,
} from './order-no';

describe('readableOrderNo', () => {
  it('내부 id 는 번호없음 접두어와 끝 6자로 줄인다', () => {
    expect(readableOrderNo('order_01KAB3C4D5E6F7G8H9J0K1M2N3')).toBe(
      '번호없음-K1M2N3'
    );
    expect(readableOrderNo('b3b0c2de-1111-4a2b-9c3d-0123456789ab')).toBe(
      '번호없음-6789AB'
    );
  });

  it('접두어가 붙은 uuid 도 내부 id 다', () => {
    expect(readableOrderNo('web-b3b0c2de-1111-4a2b-9c3d-0123456789ab')).toBe(
      '번호없음-6789AB'
    );
  });

  it('보통 주문번호는 그대로 둔다', () => {
    for (const no of [
      '3067',
      '20261117-9107',
      '2026111712345678',
      'IT-CH-89b7dc55',
      'SHOP-b3b0c2de-1111-4a2b-9c3d-0123456789ab-2026',
      'order_short',
    ]) {
      expect(readableOrderNo(no)).toBe(no);
    }
  });
});

const VENDOR = '11111111-1111-4111-8111-111111111111';

describe('판매처 주문번호', () => {
  it('판매처 id 를 떼고 받은 번호만 보인다', () => {
    expect(shownChannelOrderNo(`${VENDOR}:A:1`)).toBe('A:1');
    expect(isVendorOrderId(`${VENDOR}:1`)).toBe(true);
  });

  it.each(['order_01J8', '2026091012345', 'SO-20260101-AAAAAA', VENDOR])(
    '%s 은 그대로 둔다',
    (no) => {
      expect(shownChannelOrderNo(no)).toBe(no);
      expect(isVendorOrderId(no)).toBe(false);
    }
  );

  it('숫자 번호에만 # 을 붙인다', () => {
    expect(orderNoLabel('6275')).toBe('#6275');
    expect(orderNoLabel('B2B-1')).toBe('B2B-1');
  });
});
