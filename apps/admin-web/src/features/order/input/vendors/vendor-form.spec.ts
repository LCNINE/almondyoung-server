import { changedOf, draftOf, vendorSchema } from './vendor-form';

const valid = {
  ...draftOf(null),
  site: 'cafe24' as const,
  name: ' 예시거래처 ',
};

const messageOf = (over: Record<string, unknown>) =>
  vendorSchema.safeParse({ ...valid, ...over }).error?.issues[0];

describe('판매처 폼', () => {
  it('앞뒤 공백을 지우고 수수료율을 숫자로 바꾼다', () => {
    expect(vendorSchema.parse({ ...valid, feeRate: '5.74' })).toMatchObject({
      name: '예시거래처',
      feeRate: 5.74,
    });
    expect(vendorSchema.parse({ ...valid, feeRate: '' }).feeRate).toBe(0);
  });

  it.each([
    ['site', null, '판매처 사이트를 선택해 주세요.'],
    ['name', '  ', '판매처명을 입력해 주세요.'],
    ['feeRate', '100.1', '0부터 100까지, 소수 둘째 자리까지 적어 주세요.'],
    ['feeRate', '1.234', '0부터 100까지, 소수 둘째 자리까지 적어 주세요.'],
    [
      'siteUrl',
      'javascript:alert(1)',
      'http:// 또는 https:// 로 시작해야 합니다.',
    ],
  ])('%s 가 %j 이면 그 칸에 알린다', (key, value, message) => {
    const issue = messageOf({ [key]: value });

    expect(issue?.path).toEqual([key]);
    expect(issue?.message).toBe(message);
  });
});

it('수정은 바꾼 칸만 보낸다', () => {
  const data = vendorSchema.parse({ ...valid, memo: '새 메모' });

  expect(changedOf(data, { memo: true, isActive: false })).toEqual({
    memo: '새 메모',
  });
});
