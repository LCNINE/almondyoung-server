import {
  emptyEntryForm,
  entryFormError,
  formFromEntry,
  parseTerms,
  previewTermsOf,
  toEntryInput,
} from './entry-form';

describe('검색 사전 등록 폼 규칙', () => {
  it('쉼표와 줄바꿈으로 나눈다', () => {
    expect(parseTerms(' 알콜, 알코올\n에탄올 ,, ')).toEqual(['알콜', '알코올', '에탄올']);
  });

  it('한쪽 방향 폼을 요청 본문으로', () => {
    expect(toEntryInput({ kind: 'one_way', sourceTerm: ' 쌍테 ', termsText: '쌍꺼풀 테이프', memo: '' })).toEqual({
      kind: 'one_way',
      sourceTerm: '쌍테',
      terms: ['쌍꺼풀 테이프'],
      memo: null,
    });
  });

  it('묶음은 손님 말을 싣지 않는다', () => {
    const input = toEntryInput({ kind: 'group', sourceTerm: '남은 값', termsText: '브러시, 브러쉬', memo: '메모' });
    expect(input).toEqual({ kind: 'group', terms: ['브러시', '브러쉬'], memo: '메모' });
    expect('sourceTerm' in input).toBe(false);
  });

  it.each([
    [{ kind: 'one_way', sourceTerm: '', termsText: '테이프', memo: '' }],
    [{ kind: 'one_way', sourceTerm: '쌍테', termsText: '', memo: '' }],
    [{ kind: 'one_way', sourceTerm: '쌍테', termsText: '쌍 테', memo: '' }],
    [{ kind: 'one_way', sourceTerm: '젤', termsText: '젤네일', memo: '' }],
    [{ kind: 'group', sourceTerm: '', termsText: '브러시', memo: '' }],
    [{ kind: 'group', sourceTerm: '', termsText: 'a1,b1,c1,d1,e1,f1,g1', memo: '' }],
    [{ kind: 'group', sourceTerm: '', termsText: '브러시, 브러 시', memo: '' }],
    [{ kind: 'one_way', sourceTerm: '쌍테', termsText: 'a1,b1,c1,d1,e1,f1', memo: '' }],
  ] as const)('틀린 폼은 오류 문구가 있다: %o', (form) => {
    expect(entryFormError(form)).toEqual(expect.any(String));
  });

  it('맞는 폼은 오류가 없고 미리볼 말을 낸다', () => {
    const form = {
      kind: 'one_way',
      sourceTerm: '쌍테',
      termsText: '쌍꺼풀 테이프, 쌍커풀 테이프',
      memo: '',
    } as const;
    expect(entryFormError(form)).toBeNull();
    expect(previewTermsOf(form)).toEqual(['쌍테', '쌍꺼풀 테이프', '쌍커풀 테이프']);
  });

  it('묶음은 낱말만 미리본다', () => {
    expect(previewTermsOf({ kind: 'group', sourceTerm: '', termsText: '브러시, 브러쉬', memo: '' })).toEqual([
      '브러시',
      '브러쉬',
    ]);
  });

  it('틀린 폼은 미리볼 말이 없다', () => {
    expect(previewTermsOf({ kind: 'one_way', sourceTerm: '', termsText: '테이프', memo: '' })).toEqual([]);
  });

  it('0건 상세에서 넘어온 값으로 폼을 채운다', () => {
    expect(emptyEntryForm({ sourceTerm: '테잎', term: '테이프' })).toEqual({
      kind: 'one_way',
      sourceTerm: '테잎',
      termsText: '테이프',
      memo: '',
    });
  });

  it('저장된 항목으로 폼을 채운다', () => {
    expect(
      formFromEntry({
        id: 'e1',
        kind: 'group',
        sourceTerm: null,
        terms: ['브러시', '브러쉬'],
        status: 'active',
        origin: 'human',
        evidenceCount: null,
        memo: null,
        updatedAt: '2026-12-09T00:00:00Z',
      }),
    ).toEqual({ kind: 'group', sourceTerm: '', termsText: '브러시, 브러쉬', memo: '' });
  });

  it('메모는 500자까지', () => {
    const form = { kind: 'group', sourceTerm: '', termsText: '브러시, 브러쉬', memo: 'a'.repeat(500) } as const;
    expect(entryFormError(form)).toBeNull();
    expect(entryFormError({ ...form, memo: 'a'.repeat(501) })).toEqual(expect.any(String));
  });

  it('같은 낱말을 되풀이해 적어도 합쳐서 미리보고 저장한다', () => {
    const group = { kind: 'group', sourceTerm: '', termsText: 'a1,a1,a1,a1,a1,a1,a1,b1', memo: '' } as const;
    expect(entryFormError(group)).toBeNull();
    expect(previewTermsOf(group)).toEqual(['a1', 'b1']);
    expect(toEntryInput(group).terms).toEqual(['a1', 'b1']);
  });

  it('열한 줄을 적어도 합쳐 둘이면 둘만 보낸다', () => {
    const termsText = Array.from({ length: 11 }, (_, i) => (i % 2 ? '브러쉬' : '브러시')).join(',');
    expect(toEntryInput({ kind: 'group', sourceTerm: '', termsText, memo: '' }).terms).toEqual(['브러시', '브러쉬']);
  });

  it('공백을 빼면 50자 안이어도 공백 포함 50자를 넘으면 오류', () => {
    const term = `${'a'.repeat(25)}${' '.repeat(26)}${'b'.repeat(10)}`;
    expect(entryFormError({ kind: 'group', sourceTerm: '', termsText: `${term}, 브러시`, memo: '' })).toEqual(
      expect.any(String),
    );
    expect(entryFormError({ kind: 'one_way', sourceTerm: term, termsText: '브러시', memo: '' })).toEqual(
      expect.any(String),
    );
  });
});
