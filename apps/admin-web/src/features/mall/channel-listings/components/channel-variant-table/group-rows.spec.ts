import type { ChannelVariantRowDto } from '@/lib/types/dto/products';
import { groupRows } from './group-rows';

function row(masterId: string, variantId: string): ChannelVariantRowDto {
  return {
    variantId,
    masterId,
    productName: masterId,
    optionName: null,
    variantCode: null,
    basePrice: null,
    sellableQuantity: null,
    soldOut: false,
    productCreatedAt: '2026-12-14T00:00:00.000Z',
    listing: null,
  };
}

describe('groupRows', () => {
  it('같은 상품이 이어지면 첫 줄에만 상품명을 두고 마지막 줄에서 묶음을 닫는다', () => {
    const grouped = groupRows([
      row('a', '1'),
      row('a', '2'),
      row('a', '3'),
      row('b', '4'),
    ]);

    expect(grouped.map((r) => [r.showProductName, r.isGroupEnd])).toEqual([
      [true, false],
      [false, false],
      [false, true],
      [true, true],
    ]);
  });

  it('떨어져 있는 같은 상품은 따로 묶는다', () => {
    const grouped = groupRows([row('a', '1'), row('b', '2'), row('a', '3')]);

    expect(grouped.map((r) => r.showProductName)).toEqual([true, true, true]);
  });
});
