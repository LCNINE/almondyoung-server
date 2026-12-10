import { appendCashReceiptNumber, cashReceiptNumberError, defaultCashReceiptNumber, isValidCashReceiptNumber, resolveCashReceiptNumber } from './cms-cash-receipt';

const base = {
  holderType: 'personal' as const,
  phone: '01012345678',
  payerNumber: '900101',
  cashReceipt: true,
  cashReceiptNumber: '',
};

describe('resolveCashReceiptNumber', () => {
  it('개인 명의는 확인 단계의 휴대폰 번호로 받는다', () => {
    expect(resolveCashReceiptNumber(base)).toBe('01012345678');
  });

  it('사업자 명의는 앞 단계의 사업자등록번호로 받는다', () => {
    expect(resolveCashReceiptNumber({ ...base, holderType: 'business', payerNumber: '2208162517' })).toBe('2208162517');
  });

  it('끄면 빈 값을 보낸다', () => {
    expect(resolveCashReceiptNumber({ ...base, holderType: 'business', payerNumber: '2208162517', cashReceipt: false })).toBe('');
  });

  it('다른 번호는 숫자만 남겨 보낸다', () => {
    expect(resolveCashReceiptNumber({ ...base, cashReceiptNumber: '010-9876-5432' })).toBe('01098765432');
  });
});

describe('defaultCashReceiptNumber', () => {
  it('명의를 바꾸면 기본 번호도 따라 바뀐다', () => {
    expect(defaultCashReceiptNumber(base)).toBe('01012345678');
    expect(defaultCashReceiptNumber({ ...base, holderType: 'business', payerNumber: '2208162517' })).toBe('2208162517');
  });
});

describe('isValidCashReceiptNumber', () => {
  it('휴대폰 번호와 검증 숫자가 맞는 사업자등록번호만 받는다', () => {
    expect(isValidCashReceiptNumber('01012345678')).toBe(true);
    expect(isValidCashReceiptNumber('2208162517')).toBe(true);
    expect(isValidCashReceiptNumber('0101234')).toBe(false);
    expect(isValidCashReceiptNumber('2208162518')).toBe(false);
  });
});

describe('cashReceiptNumberError', () => {
  it('입력 중에는 덜 친 번호에 오류를 띄우지 않는다', () => {
    expect(cashReceiptNumberError('010123', false)).toBeNull();
  });

  it('칸을 벗어나면 덜 친 번호에 오류를 띄운다', () => {
    expect(cashReceiptNumberError('010123', true)).toBe('휴대폰 번호나 사업자등록번호 10자리를 넣어주세요.');
  });

  it('12자리를 붙여 넣으면 자르지 않고 바로 오류를 띄운다', () => {
    expect(cashReceiptNumberError('010123456789', false)).not.toBeNull();
  });

  it('비어 있거나 맞는 번호면 오류가 없다', () => {
    expect(cashReceiptNumberError('', true)).toBeNull();
    expect(cashReceiptNumberError('01012345678', true)).toBeNull();
  });
});

describe('appendCashReceiptNumber', () => {
  it('번호를 넣으면 폼 데이터에 cashReceiptNumber 가 실린다', () => {
    const formData = new FormData();

    appendCashReceiptNumber(formData, { ...base, cashReceiptNumber: '010-9876-5432' });

    expect(formData.get('cashReceiptNumber')).toBe('01098765432');
  });

  it('비우면 기본 번호가 실린다', () => {
    const formData = new FormData();

    appendCashReceiptNumber(formData, base);

    expect(formData.get('cashReceiptNumber')).toBe('01012345678');
  });

  it('건드리지 않았으면 필드를 싣지 않아 저장된 설정이 그대로다', () => {
    const formData = new FormData();

    appendCashReceiptNumber(formData, base, false);

    expect(formData.has('cashReceiptNumber')).toBe(false);
  });

  it('끄면 빈 문자열이 실려 저장된 번호를 지운다', () => {
    const formData = new FormData();

    appendCashReceiptNumber(formData, { ...base, cashReceipt: false });

    expect(formData.has('cashReceiptNumber')).toBe(true);
    expect(formData.get('cashReceiptNumber')).toBe('');
  });
});
