import { contactProblem, validateTourForm } from './form';

const valid = { name: '네일 아틀리에', categoryId: 'c1', photoFileIds: ['f1'] };

describe('validateTourForm', () => {
  it('통과하면 빈 객체', () => {
    expect(validateTourForm(valid)).toEqual({});
  });

  it('이름이 비면 에러', () => {
    expect(validateTourForm({ ...valid, name: '' }).name).toBe('매장 이름을 입력하세요.');
  });

  it('이름이 공백만이어도 에러', () => {
    expect(validateTourForm({ ...valid, name: '   ' }).name).toBe('매장 이름을 입력하세요.');
  });

  it('업종이 없으면 에러', () => {
    expect(validateTourForm({ ...valid, categoryId: '' }).categoryId).toBe('업종을 고르세요.');
  });

  it('사진이 없으면 에러', () => {
    expect(validateTourForm({ ...valid, photoFileIds: [] }).photos).toBe('사진을 한 장 이상 올리세요.');
  });

  it('사진이 31장이면 에러, 30장은 통과', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);

    expect(validateTourForm({ ...valid, photoFileIds: ids(31) }).photos).toBe('사진은 30장까지 올릴 수 있습니다.');
    expect(validateTourForm({ ...valid, photoFileIds: ids(30) }).photos).toBeUndefined();
  });
});

describe('contactProblem', () => {
  it.each([
    [{ name: '홈랩스 대표', phone: '010-0000-0000', email: '' }, ''],
    [{ name: '본사', phone: '0317947750', email: '' }, ''],
    [{ name: ' ', phone: '010-0000-0000', email: '' }, '연락처 이름을 입력하세요.'],
    [{ name: '대표', phone: '', email: '' }, '전화번호를 입력하세요.'],
    [{ name: '대표', phone: '12345', email: '' }, '전화번호 형식을 확인하세요.'],
    [{ name: '대표', phone: '010-0000-0000', email: 'builder@example.com' }, ''],
    [{ name: '대표', phone: '010-0000-0000', email: 'builder' }, '이메일 형식을 확인하세요.'],
  ])('%p → %p', (form, expected) => {
    expect(contactProblem(form)).toBe(expected);
  });
});
