import { cashReceiptNumberUpdate } from './cms-receipt-fields';

describe('cashReceiptNumberUpdate', () => {
  it('값이 오면 그 번호로 저장한다', () => {
    expect(cashReceiptNumberUpdate('01012345678')).toEqual({ cashReceiptNumber: '01012345678' });
  });

  it('빈 값이면 번호를 지운다', () => {
    expect(cashReceiptNumberUpdate('')).toEqual({ cashReceiptNumber: null });
  });

  it('null 이면 번호를 지운다', () => {
    expect(cashReceiptNumberUpdate(null)).toEqual({ cashReceiptNumber: null });
  });

  it('키가 없으면 그대로 둔다', () => {
    expect(cashReceiptNumberUpdate(undefined)).toEqual({});
  });
});
