import { DictionaryEntry, expandWithEntries, MAX_ALTERNATIVES, SearchDictionaryService } from './search-dictionary.service';

const entries: DictionaryEntry[] = [
  { from: '글루', to: ['접착제'] },
  { from: '쌍테', to: ['쌍꺼풀 테이프'] },
  { from: '코스', to: ['코스메틱'] },
];

describe('expandWithEntries', () => {
  it('원래 검색어가 항상 첫 번째', () => {
    expect(expandWithEntries('글루', entries)[0]).toBe('글루');
  });

  it('검색어 전체가 일치하면 푼다', () => {
    expect(expandWithEntries('쌍테', entries)).toEqual(['쌍테', '쌍꺼풀 테이프']);
  });

  it('공백으로 나뉜 낱말 하나가 일치하면 그 낱말만 바꾼다', () => {
    expect(expandWithEntries('노몬드 글루', entries)).toEqual(['노몬드 글루', '노몬드 접착제']);
  });

  it('낱말 속 부분일치는 풀지 않는다', () => {
    expect(expandWithEntries('코스메틱', entries)).toEqual(['코스메틱']);
  });

  it('대소문자·앞뒤 공백을 무시한다', () => {
    expect(expandWithEntries('  ALCOHOL ', [{ from: 'alcohol', to: ['알콜'] }])).toEqual(['ALCOHOL', '알콜']);
  });

  it('띄어 쓴 검색어 전체도 공백을 지우고 견준다', () => {
    expect(expandWithEntries('쌍 테', entries)).toEqual(['쌍 테', '쌍꺼풀 테이프']);
  });

  it(`대안은 원래 검색어 포함 ${MAX_ALTERNATIVES}개까지`, () => {
    const many = [{ from: '롯드', to: Array.from({ length: 10 }, (_, i) => `대안${i}`) }];
    expect(expandWithEntries('롯드', many)).toHaveLength(MAX_ALTERNATIVES);
  });

  it('같은 대안을 두 번 싣지 않는다', () => {
    const dup = [
      { from: '글루', to: ['접착제', '접착제'] },
    ];
    expect(expandWithEntries('글루', dup)).toEqual(['글루', '접착제']);
  });

  it('빈 검색어는 빈 배열', () => {
    expect(expandWithEntries('   ', entries)).toEqual([]);
  });

  it('사전에 없는 말은 원래 검색어만', () => {
    expect(expandWithEntries('테이프', entries)).toEqual(['테이프']);
  });
});

describe('SearchDictionaryService', () => {
  it('코드의 동의어 묶음을 서로 푼다', () => {
    const expanded = new SearchDictionaryService().expand('알콜');
    expect(expanded[0]).toBe('알콜');
    expect(expanded).toEqual(expect.arrayContaining(['에탄올', '알코올']));
  });

  it('묶음의 다른 쪽에서도 풀린다', () => {
    expect(new SearchDictionaryService().expand('접착제')).toEqual(['접착제', '글루']);
  });
});
