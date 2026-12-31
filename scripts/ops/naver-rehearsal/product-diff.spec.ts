import { changedPaths, unexpectedChanges } from './product-diff';

const product = () => ({
  statusType: 'SALE',
  salePrice: 10000,
  stockQuantity: 8,
  customerBenefit: { immediateDiscountPolicy: { discountMethod: { value: 1000 } } },
  detailAttribute: {
    optionInfo: {
      optionCombinations: [
        { id: 1, stockQuantity: 3, price: 500, usable: true },
        { id: 2, stockQuantity: 5, price: 0, usable: false },
      ],
    },
  },
});

describe('changedPaths', () => {
  it('옵션 재고만 바뀌면 그 칸 한 줄이 나온다', () => {
    const after = product();
    after.detailAttribute.optionInfo.optionCombinations[0].stockQuantity = 0;

    expect(changedPaths(product(), after)).toEqual([
      { path: 'detailAttribute.optionInfo.optionCombinations[0].stockQuantity', before: 3, after: 0 },
    ]);
  });

  it('옵션가가 0 이 되거나 할인이 사라지면 그 경로가 나온다', () => {
    const after = { ...product(), customerBenefit: {} };
    after.detailAttribute.optionInfo.optionCombinations[0].price = 0;

    expect(changedPaths(product(), after).map((change) => change.path)).toEqual([
      'customerBenefit.immediateDiscountPolicy',
      'detailAttribute.optionInfo.optionCombinations[0].price',
    ]);
  });

  it('같으면 빈 배열이다', () => {
    expect(changedPaths(product(), product())).toEqual([]);
  });

  it('줄어든 옵션은 그 자리가 나온다', () => {
    const after = product();
    after.detailAttribute.optionInfo.optionCombinations.pop();

    expect(changedPaths(product(), after).map((change) => change.path)).toEqual([
      'detailAttribute.optionInfo.optionCombinations[1]',
    ]);
  });

  it('배열이 객체로 바뀌면 통째로 바뀐 것이다', () => {
    expect(changedPaths({ tags: [] }, { tags: {} })).toEqual([{ path: 'tags', before: [], after: {} }]);
  });
});

describe('unexpectedChanges', () => {
  const unexpected = (paths: string[]) =>
    unexpectedChanges(paths.map((path) => ({ path, before: 1, after: 2 }))).map((change) => change.path);

  it('재고 수량과 판매 상태는 바뀌어도 된다', () => {
    expect(
      unexpected(['statusType', 'stockQuantity', 'detailAttribute.optionInfo.optionStandards[1].stockQuantity']),
    ).toEqual([]);
  });

  it('그 밖의 칸은 모두 걸린다', () => {
    const paths = [
      'salePrice',
      'customerBenefit.immediateDiscountPolicy',
      'detailAttribute.optionInfo.optionCombinations[0].price',
      'detailAttribute.optionInfo.optionCombinations[0].usable',
      'detailAttribute.optionInfo.optionCombinations[1]',
      'detailAttribute.optionInfo.useStockManagement',
      'channel.statusType',
    ];

    expect(unexpected(paths)).toEqual(paths);
  });
});
