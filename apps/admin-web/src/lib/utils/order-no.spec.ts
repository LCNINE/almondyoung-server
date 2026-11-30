import { readableOrderNo } from './order-no';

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
