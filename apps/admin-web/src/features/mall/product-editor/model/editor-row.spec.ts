import { getRequiredGaps, type EditorRow } from './editor-row';

function row(patch: Partial<EditorRow> = {}): EditorRow {
  return {
    key: 'single',
    variantId: null,
    label: '',
    price: 1800,
    membershipPrice: null,
    sku: null,
    bundle: null,
    quantityPerSale: 1,
    saleMode: 'stock',
    date: null,
    discontinuing: false,
    active: true,
    ...patch,
  };
}

const filled = { name: '속눈썹', categoryId: 'cat-1' };

describe('getRequiredGaps', () => {
  it('다 채웠으면 비어 있다', () => {
    expect(getRequiredGaps({ ...filled, rows: [row()] })).toEqual([]);
  });

  it('상품명, 카테고리, 판매가를 순서대로 알려 준다', () => {
    expect(
      getRequiredGaps({
        name: '  ',
        categoryId: null,
        rows: [row({ price: null })],
      })
    ).toEqual(['name', 'category', 'price']);
  });

  it.each(['새 상품', ' 새 상품 '])(
    '처음에 들어 있는 이름 %j 는 아직 안 쓴 것이다',
    (name) => {
      expect(getRequiredGaps({ ...filled, name, rows: [row()] })).toEqual([
        'name',
      ]);
    }
  );

  it('처음 이름에 말을 더하면 쓴 것이다', () => {
    expect(
      getRequiredGaps({ ...filled, name: '새 상품 세트', rows: [row()] })
    ).toEqual([]);
  });

  it('판매 안 함 옵션의 빈 가격은 보지 않는다', () => {
    expect(
      getRequiredGaps({
        ...filled,
        rows: [row(), row({ price: null, active: false })],
      })
    ).toEqual([]);
  });

  it('모든 옵션이 판매 안 함이면 가격이 빠진 것이다', () => {
    expect(
      getRequiredGaps({ ...filled, rows: [row({ active: false })] })
    ).toEqual(['price']);
  });

  it('0원은 빈 가격이다', () => {
    expect(getRequiredGaps({ ...filled, rows: [row({ price: 0 })] })).toEqual([
      'price',
    ]);
  });
});
