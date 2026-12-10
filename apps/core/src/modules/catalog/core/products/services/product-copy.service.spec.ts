import { copiedProductName, remapCombination, remapIds } from './product-copy.service';

describe('product copy helpers', () => {
  it('이름 뒤에 (복사)를 붙이고 255자를 넘기지 않는다', () => {
    expect(copiedProductName('네일 팁')).toBe('네일 팁 (복사)');

    const long = copiedProductName('가'.repeat(300));

    expect(long).toHaveLength(255);
    expect(long.endsWith(' (복사)')).toBe(true);
  });

  it('가격 규칙 대상 id 를 새 id 로 바꾸고 이 상품에 없는 id 는 버린다', () => {
    const map = new Map([
      ['a', 'A'],
      ['b', 'B'],
    ]);

    expect(remapIds(['a', 'x', 'b'], map)).toEqual(['A', 'B']);
    expect(remapIds(null, map)).toBeNull();
  });

  it('수량 할인 옵션 조합 키를 새 옵션값 id 로 바꾸고 다시 정렬한다', () => {
    const map = new Map([
      ['a', 'z'],
      ['b', 'y'],
    ]);

    expect(remapCombination('a+b', map)).toBe('y+z');
    expect(remapCombination('a+missing', map)).toBeNull();
  });
});
