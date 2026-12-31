import type { NaverOriginProduct } from '../../../apps/channel-adapter/src/zods/naver/naver.product.zod';
import { changedPaths, unexpectedChanges, type SendTarget } from './product-diff';

const product = (statusType: NaverOriginProduct['statusType'] = 'SALE') => ({
  statusType,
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
  const option = (id: number) => ({ kind: 'combination', id, usable: true }) as const;
  type Product = ReturnType<typeof product>;
  const optionsOf = (value: Product) => value.detailAttribute.optionInfo.optionCombinations;

  const unexpected = (target: SendTarget, change: (after: Product) => void) => {
    const after = product();
    change(after);
    return unexpectedChanges(changedPaths(product(), after), product(), target).map(({ path }) => path);
  };

  it('보낸 옵션의 재고, 상품 합계, 판매 상태는 바뀌어도 된다', () => {
    const paths = unexpected(option(2), (after) => {
      optionsOf(after)[1].stockQuantity = 0;
      after.stockQuantity = 3;
      after.statusType = 'OUTOFSTOCK';
    });

    expect(paths).toEqual([]);
  });

  it('보내지 않은 옵션의 재고가 바뀌면 걸린다', () => {
    const paths = unexpected(option(2), (after) => {
      optionsOf(after)[0].stockQuantity = 0;
      optionsOf(after)[1].stockQuantity = 0;
    });

    expect(paths).toEqual(['detailAttribute.optionInfo.optionCombinations[0].stockQuantity']);
  });

  it('상품 재고를 보냈으면 옵션 재고는 하나도 바뀌면 안 된다', () => {
    const paths = unexpected({ kind: 'product' }, (after) => {
      after.stockQuantity = 3;
      optionsOf(after)[1].stockQuantity = 0;
    });

    expect(paths).toEqual(['detailAttribute.optionInfo.optionCombinations[1].stockQuantity']);
  });

  it('옵션 순서가 바뀌면 같은 자리에 온 다른 옵션을 보낸 옵션으로 보지 않는다', () => {
    const paths = unexpected(option(2), (after) => {
      optionsOf(after).reverse();
    });

    expect(paths).toContain('detailAttribute.optionInfo.optionCombinations[1].id');
  });

  it('그 밖의 칸은 보낸 옵션의 것이라도 모두 걸린다', () => {
    const paths = unexpected(option(1), (after) => {
      after.salePrice = 0;
      after.customerBenefit.immediateDiscountPolicy.discountMethod.value = 0;
      optionsOf(after)[0].price = 0;
      optionsOf(after)[0].usable = false;
      optionsOf(after).pop();
    });

    expect(paths).toEqual([
      'salePrice',
      'customerBenefit.immediateDiscountPolicy.discountMethod.value',
      'detailAttribute.optionInfo.optionCombinations[0].price',
      'detailAttribute.optionInfo.optionCombinations[0].usable',
      'detailAttribute.optionInfo.optionCombinations[1]',
    ]);
  });
});
