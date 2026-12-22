import { describe, expect, it } from 'vitest';
import { StockError } from './api';
import { pickedGroups, pickedTargets, runEach, targetName } from './batch';
import { group, sku } from './__fixtures__/renderStock';

describe('runEach', () => {
  it('하나씩 부르고 완료·실패·건너뜀을 나눠 센다', async () => {
    const order: string[] = [];

    const result = await runEach(
      ['a', 'b', 'c'],
      (name) => name,
      async (name) => {
        order.push(name);

        if (name === 'b') {
          throw new StockError('안 돼요');
        }

        if (name === 'c') {
          return { skip: '이미 그래요' };
        }

        return 'done';
      }
    );

    expect(order).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({
      done: 1,
      failed: [{ name: 'b', reason: '안 돼요' }],
      skipped: [{ name: 'c', reason: '이미 그래요' }],
    });
  });
});

describe('pickedTargets·pickedGroups', () => {
  const groups = [
    group({ skus: [sku(), sku({ skuId: 'sku-2' })] }),
    group({ groupId: 'g-2', skus: [sku({ skuId: 'sku-3' })] }),
  ];

  it('지금 쪽에 보이는 고른 옵션만 돌려준다', () => {
    const picked = new Set(['sku-2', 'gone']);

    expect(pickedTargets(groups, picked)).toEqual([
      { group: groups[0], sku: groups[0].skus[1] },
    ]);
    expect(pickedGroups(groups, picked)).toEqual([groups[0]]);
  });

  it('이름은 상품명 · 옵션명이고 둘이 같으면 하나만 쓴다', () => {
    expect(targetName({ group: groups[0], sku: groups[0].skus[0] })).toBe(
      '프로 엣지 반영구 디자인 펜슬 · 화이트'
    );
    expect(
      targetName({
        group: group({ groupName: '단품' }),
        sku: sku({ skuName: '단품' }),
      })
    ).toBe('단품');
  });
});
