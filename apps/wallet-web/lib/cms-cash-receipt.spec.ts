import { defaultCashReceiptNumber, isValidCashReceiptNumber, resolveCashReceiptNumber } from './cms-cash-receipt';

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
