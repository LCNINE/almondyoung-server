import { groupStock, isOptionOf } from './stock-groups';

function skusOf(...names: string[]) {
  return names.map((name, index) => ({ id: `s${index}`, name }));
}

function shape(...names: string[]) {
  return groupStock(skusOf(...names)).map(({ product, skus }) => [
    product,
    skus.map((sku) => sku.name),
  ]);
}

it('같은 상품명의 옵션을 첫 항목 자리에 모은다', () => {
  expect(shape('젤 [핑크]', '글루', '젤[블랙]', '젤')).toEqual([
    ['젤', ['젤 [핑크]', '젤[블랙]']],
    [null, ['글루']],
    [null, ['젤']],
  ]);
});

it('옵션이 하나만 보이거나 옵션 이름이 비었으면 묶지 않는다', () => {
  expect(shape('젤 [핑크]', '글루 []', '글루 []')).toEqual([
    [null, ['젤 [핑크]']],
    [null, ['글루 []']],
    [null, ['글루 []']],
  ]);
});

it('이름 앞부분만 같은 상품은 옵션으로 보지 않는다', () => {
  const [option, other, plain] = skusOf('젤 [핑크]', '젤 네일 [핑크]', '젤');

  expect(isOptionOf('젤', option)).toBe(true);
  expect(isOptionOf('젤', other)).toBe(false);
  expect(isOptionOf('젤', plain)).toBe(false);
});
