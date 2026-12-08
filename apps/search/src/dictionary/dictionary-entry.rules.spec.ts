import { BadRequestError } from '@app/shared';
import {
  cleanEntryInput,
  DictionaryEntryInput,
  entryKeys,
  findKeyClash,
  groupKey,
  toDictionaryEntries,
} from './dictionary-entry.rules';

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
    ['공백까지 50자를 넘는 낱말(정규화하면 50자 이하)', { kind: 'group', terms: [`${'가나 '.repeat(18)}`, '브러시'] }],
    ['공백까지 50자를 넘는 손님 말', { kind: 'one_way', sourceTerm: `${'가나 '.repeat(18)}`, terms: ['브러시'] }],
    ['쉼표가 든 낱말', { kind: 'group', terms: ['브러시,솔', '브러쉬'] }],
    ['줄바꿈이 든 낱말', { kind: 'group', terms: ['브러시\n솔', '브러쉬'] }],
    ['캐리지리턴이 든 낱말', { kind: 'group', terms: ['브러시\r솔', '브러쉬'] }],
    ['쉼표가 든 손님 말', { kind: 'one_way', sourceTerm: '쌍,테', terms: ['테이프'] }],
    ['줄바꿈이 든 손님 말', { kind: 'one_way', sourceTerm: '쌍\n테', terms: ['테이프'] }],
  ] as const)('%s 는 BadRequestError', (_name, input) => {
    expect(() => cleanEntryInput(input as unknown as DictionaryEntryInput)).toThrow(BadRequestError);
  });
});

describe('cleanEntryInput 경계', () => {
  it('공백까지 정확히 50자인 낱말은 받는다', () => {
    const term = `${'가나 '.repeat(16)}가나`; // 16*3 + 2 = 50
    expect(term).toHaveLength(50);
    expect(cleanEntryInput({ kind: 'group', terms: [term, '브러시'] }).terms).toHaveLength(2);
  });
  it('찾을 말 5개인 한쪽 방향은 받는다', () => {
    expect(
      cleanEntryInput({ kind: 'one_way', sourceTerm: '롯드', terms: ['a1', 'b1', 'c1', 'd1', 'e1'] }).terms,
    ).toHaveLength(5);
  });
  it('낱말 6개인 묶음은 받는다', () => {
    expect(cleanEntryInput({ kind: 'group', terms: ['a1', 'b1', 'c1', 'd1', 'e1', 'f1'] }).terms).toHaveLength(6);
  });
});

describe('entryKeys', () => {
  it('한쪽 방향은 손님 말 하나, 묶음은 낱말 전부의 정규화 값', () => {
    expect(entryKeys({ kind: 'one_way', sourceNorm: '쌍테', terms: ['테이프'] })).toEqual(['쌍테']);
    expect(entryKeys({ kind: 'group', sourceNorm: null, terms: ['Al cohol', '알콜'] })).toEqual(['alcohol', '알콜']);
  });
});

describe('findKeyClash', () => {
  const rows = [
    { id: 'g1', kind: 'group' as const, sourceNorm: null, terms: ['롯드', '로드'] },
    { id: 'o1', kind: 'one_way' as const, sourceNorm: '쌍테', terms: ['테이프'] },
  ];
  it('겹치는 키와 그 항목을 돌려준다', () => {
    const clash = findKeyClash({ kind: 'one_way', sourceNorm: '롯드', terms: ['x1'] }, rows);
    expect(clash?.key).toBe('롯드');
    expect(clash?.row.id).toBe('g1');
  });
  it('찾을 말은 키가 아니므로 겹쳐도 된다', () => {
    expect(findKeyClash({ kind: 'one_way', sourceNorm: '신규', terms: ['롯드'] }, rows)).toBeUndefined();
  });
  it('자기 자신은 건너뛴다', () => {
    expect(findKeyClash({ kind: 'group', sourceNorm: null, terms: ['롯드', '로드'] }, rows, 'g1')).toBeUndefined();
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
