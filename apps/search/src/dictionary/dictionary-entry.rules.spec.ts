import { BadRequestError } from '@app/shared';
import { cleanEntryInput, DictionaryEntryInput, groupKey, toDictionaryEntries } from './dictionary-entry.rules';

describe('cleanEntryInput', () => {
  it('한쪽 방향: 앞뒤 공백을 지우고 손님 말의 정규화 값을 만든다', () => {
    expect(cleanEntryInput({ kind: 'one_way', sourceTerm: ' 쌍 테 ', terms: [' 쌍꺼풀 테이프 '] })).toEqual({
      kind: 'one_way',
      sourceTerm: '쌍 테',
      sourceNorm: '쌍테',
      terms: ['쌍꺼풀 테이프'],
    });
  });
  it('묶음: 손님 말은 null, 정규화해서 같은 낱말은 하나만 남긴다', () => {
    expect(cleanEntryInput({ kind: 'group', terms: ['브러시', '브러쉬', ' 브러 시'] })).toEqual({
      kind: 'group',
      sourceTerm: null,
      sourceNorm: null,
      terms: ['브러시', '브러쉬'],
    });
  });
  it.each([
    ['손님 말 없음', { kind: 'one_way', sourceTerm: ' ', terms: ['테이프'] }],
    ['찾을 말 없음', { kind: 'one_way', sourceTerm: '쌍테', terms: [' '] }],
    ['자기 자신으로 푼다', { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍 테'] }],
    ['한 글자 손님 말', { kind: 'one_way', sourceTerm: '젤', terms: ['젤네일'] }],
    ['묶음이 한 낱말', { kind: 'group', terms: ['브러시', '브러 시'] }],
    ['한 글자 낱말이 든 묶음', { kind: 'group', terms: ['젤', '젤네일'] }],
    ['51자 낱말', { kind: 'group', terms: ['가'.repeat(51), '브러시'] }],
    [
      '찾을 말이 6개(대안 상한을 넘는다)',
      { kind: 'one_way', sourceTerm: '롯드', terms: ['a1', 'b1', 'c1', 'd1', 'e1', 'f1'] },
    ],
    ['묶음이 7개', { kind: 'group', terms: ['a1', 'b1', 'c1', 'd1', 'e1', 'f1', 'g1'] }],
  ] as const)('%s 는 BadRequestError', (_name, input) => {
    expect(() => cleanEntryInput(input as unknown as DictionaryEntryInput)).toThrow(BadRequestError);
  });
});

describe('groupKey', () => {
  it('순서·공백·대소문자가 달라도 같은 묶음이면 같다', () => {
    expect(groupKey(['Alcohol', '알 콜'])).toBe(groupKey(['알콜', 'alcohol']));
  });
});

describe('toDictionaryEntries', () => {
  it('한쪽 방향은 한 줄, 묶음은 낱말마다 나머지로 편다', () => {
    expect(
      toDictionaryEntries([
        { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] },
        { kind: 'group', sourceTerm: null, terms: ['알콜', '알코올', '에탄올'] },
      ]),
    ).toEqual([
      { from: '쌍테', to: ['쌍꺼풀 테이프'] },
      { from: '알콜', to: ['알코올', '에탄올'] },
      { from: '알코올', to: ['알콜', '에탄올'] },
      { from: '에탄올', to: ['알콜', '알코올'] },
    ]);
  });
  it('손님 말이 빈 한쪽 방향 행은 건너뛴다', () => {
    expect(toDictionaryEntries([{ kind: 'one_way', sourceTerm: null, terms: ['테이프'] }])).toEqual([]);
  });
});
