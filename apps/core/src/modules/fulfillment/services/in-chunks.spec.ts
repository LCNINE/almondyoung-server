import { inChunks } from './in-chunks';

describe('inChunks', () => {
  it('크기만큼 잘라 순서대로 돌려준다', () => {
    expect(inChunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('빈 배열은 빈 배열이다', () => {
    expect(inChunks([], 3)).toEqual([]);
  });

  it('크기가 1 보다 작으면 던진다', () => {
    expect(() => inChunks([1], 0)).toThrow();
  });
});
