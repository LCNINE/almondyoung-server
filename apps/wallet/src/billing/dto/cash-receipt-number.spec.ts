import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CmsBankAccountDto } from './index';
import { cashReceiptNumberUpdate } from '../../cms/cms-receipt-fields';

const account = {
  paymentCompany: '088',
  payerName: '홍길동',
  payerNumber: '900101',
  paymentNumber: '110123456789',
  phone: '01012345678',
};

const errorsOn = (cashReceiptNumber: unknown) =>
  validateSync(plainToInstance(CmsBankAccountDto, { ...account, cashReceiptNumber }))
    .filter((e) => e.property === 'cashReceiptNumber');

describe('CmsBankAccountDto.cashReceiptNumber', () => {
  it('휴대폰 번호와 검증 숫자가 맞는 사업자등록번호를 받는다', () => {
    expect(errorsOn('01012345678')).toHaveLength(0);
    expect(errorsOn('2208162517')).toHaveLength(0);
  });

  it('빈 값(안 받기)과 키 없음을 받는다', () => {
    expect(errorsOn('')).toHaveLength(0);
    expect(errorsOn(undefined)).toHaveLength(0);
  });

  it('검증 숫자가 틀린 사업자등록번호를 거절한다', () => {
    expect(errorsOn('1234567890')).not.toHaveLength(0);
  });

  it('null 을 거절한다', () => {
    expect(errorsOn(null)).not.toHaveLength(0);
  });
});

describe('cashReceiptNumberUpdate 에 null 이 와도', () => {
  it('번호를 지우는 것으로 본다', () => {
    expect(cashReceiptNumberUpdate(null)).toEqual({ cashReceiptNumber: null });
  });
});
