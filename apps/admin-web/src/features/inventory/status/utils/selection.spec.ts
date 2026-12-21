import { group, sku } from './__fixtures__/stock';
import { pickedGroups, pickedTargets, targetName } from './selection';

const groups = [
  group({ skus: [sku(), sku({ skuId: 'sku-2' })] }),
  group({ groupId: 'g-2', skus: [sku({ skuId: 'sku-3' })] }),
];

it('지금 쪽에 보이는 고른 옵션과 그 상품만 돌려준다', () => {
  const picked = new Set(['sku-2', 'gone']);

  expect(pickedTargets(groups, picked)).toEqual([
    { group: groups[0], sku: groups[0].skus[1] },
  ]);
  expect(pickedGroups(groups, picked)).toEqual([groups[0]]);
});

it('이름은 상품명 · 옵션명이고 둘이 같으면 하나만 쓴다', () => {
  expect(targetName({ group: groups[0], sku: groups[0].skus[0] })).toBe(
    '케이스 땅콩 브러쉬 · 필튜브'
  );
  expect(
    targetName({
      group: group({ groupName: '단품' }),
      sku: sku({ skuName: '단품' }),
    })
  ).toBe('단품');
});
