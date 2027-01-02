import { findNewSkuGap } from './new-sku';

const VALUES = {
  stockType: 'infinite' as const,
  deliveryProfileId: '',
  directSupplierId: '',
};

describe('findNewSkuGap', () => {
  it('재고 이름은 앞뒤 빈칸을 빼고 255자까지 받는다', () => {
    const longest = '가'.repeat(255);

    expect(findNewSkuGap(['젤', ` ${longest} `], VALUES)).toBeNull();
    expect(findNewSkuGap(['젤', `${longest}가`], VALUES)).toBe(
      '재고 이름은 255자까지 쓸 수 있어요.'
    );
  });

  it('이모지는 보이는 대로 한 글자로 센다', () => {
    expect(findNewSkuGap(['😀'.repeat(255)], VALUES)).toBeNull();
    expect(findNewSkuGap(['😀'.repeat(256)], VALUES)).not.toBeNull();
  });
});
