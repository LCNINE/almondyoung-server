import { spacingVariant } from './spacing';

const segments: Record<string, string[]> = { 노몬드글루: ['노몬드', '글루'], 캐릭터브러쉬: ['캐릭터', '브러쉬'] };
const segment = (word: string): string[] | null => segments[word] ?? null;

describe('spacingVariant', () => {
  it('붙여 쓴 낱말을 띄어 쓴 검색어로 바꾼다', () => {
    expect(spacingVariant('노몬드글루', segment)).toBe('노몬드 글루');
  });

  it('가를 수 있는 낱말만 바꾸고 나머지는 둔다', () => {
    expect(spacingVariant('캐릭터브러쉬 세트', segment)).toBe('캐릭터 브러쉬 세트');
  });

  it('가를 낱말이 없으면 null', () => {
    expect(spacingVariant('노몬드 글루', segment)).toBeNull();
    expect(spacingVariant('   ', segment)).toBeNull();
  });
});
