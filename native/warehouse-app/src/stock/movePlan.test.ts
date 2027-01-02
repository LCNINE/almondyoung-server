import { describe, expect, it } from 'vitest';
import { planMoves, sourcesOf, type MoveSource } from './movePlan';

const at = (
  locationId: string,
  locationCode: string,
  quantity: number
): MoveSource => ({ locationId, locationCode, quantity });

describe('sourcesOf', () => {
  it('정상 재고가 있는 선반만 코드 순으로 합쳐서 준다', () => {
    expect(
      sourcesOf([
        {
          locationId: 'l2',
          locationCode: 'C-02',
          stockState: 'ON_HAND',
          quantity: 2,
        },
        {
          locationId: 'l1',
          locationCode: 'C-01',
          stockState: 'ON_HAND',
          quantity: 1,
        },
        {
          locationId: 'l3',
          locationCode: 'C-03',
          stockState: 'DEFECTIVE',
          quantity: 5,
        },
        {
          locationId: 'l4',
          locationCode: 'C-04',
          stockState: 'ON_HAND',
          quantity: 0,
        },
        {
          locationId: 'l2',
          locationCode: 'C-02',
          stockState: 'ON_HAND',
          quantity: 1,
        },
      ])
    ).toEqual([at('l1', 'C-01', 1), at('l2', 'C-02', 3)]);
  });
});

describe('planMoves', () => {
  it('한 곳에 있으면 전량을 한 줄로 옮긴다', () => {
    expect(
      planMoves(
        [{ name: '펜 · 화이트', skuId: 's1', sources: [at('l1', 'C-01', 4)] }],
        'to'
      )
    ).toEqual({
      lines: [
        { skuId: 's1', fromLocationId: 'l1', toLocationId: 'to', quantity: 4 },
      ],
      skipped: [],
    });
  });

  it('이미 새 위치에만 있으면 건너뛴다', () => {
    expect(
      planMoves(
        [{ name: '펜 · 화이트', skuId: 's1', sources: [at('to', 'D-01', 4)] }],
        'to'
      )
    ).toEqual({
      lines: [],
      skipped: [{ name: '펜 · 화이트', reason: '이미 그 위치에 있어요' }],
    });
  });

  it('두 곳 중 새 위치와 같은 곳은 빼고 나머지를 옮긴다', () => {
    expect(
      planMoves(
        [
          {
            name: '펜 · 화이트',
            skuId: 's1',
            sources: [at('l1', 'C-01', 2), at('to', 'D-01', 4)],
          },
        ],
        'to'
      ).lines
    ).toEqual([
      { skuId: 's1', fromLocationId: 'l1', toLocationId: 'to', quantity: 2 },
    ]);
  });

  it('재고가 없으면 건너뛴다', () => {
    expect(
      planMoves([{ name: '펜 · 화이트', skuId: 's1', sources: [] }], 'to')
    ).toEqual({
      lines: [],
      skipped: [{ name: '펜 · 화이트', reason: '옮길 재고가 없어요' }],
    });
  });

  it('고른 수량이 있으면 그만큼만, 0 인 선반은 옮기지 않는다', () => {
    expect(
      planMoves(
        [
          {
            name: '펜 · 화이트',
            skuId: 's1',
            sources: [at('loc1', 'C-01', 3), at('loc2', 'C-02', 5)],
            picks: { loc1: 2, loc2: 0 },
          },
        ],
        'to'
      ).lines
    ).toEqual([
      { skuId: 's1', fromLocationId: 'loc1', toLocationId: 'to', quantity: 2 },
    ]);
  });
});
