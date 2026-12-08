import { cmsReceiptFields } from './cms-receipt-fields';

describe('cmsReceiptFields', () => {
  it('휴대폰 번호가 오면 소득공제 발급을 켠다', () => {
    expect(cmsReceiptFields('01012345678', 'off')).toEqual({ receiptFlag: 'Y', receiptNumber: '01012345678' });
  });

  it('사업자등록번호가 오면 그 번호로 발급을 켠다', () => {
    expect(cmsReceiptFields('1234567890', 'keep')).toEqual({ receiptFlag: 'Y', receiptNumber: '1234567890' });
  });

  it('빈 값이면 발급을 끈다', () => {
    expect(cmsReceiptFields('', 'keep')).toEqual({ receiptFlag: 'N' });
  });

  it('등록 때 값이 없으면 발급하지 않는다', () => {
    expect(cmsReceiptFields(undefined, 'off')).toEqual({ receiptFlag: 'N' });
  });

  it('수정 때 값이 없으면 효성의 기존 설정을 건드리지 않는다', () => {
    expect(cmsReceiptFields(undefined, 'keep')).toEqual({});
  });
});
