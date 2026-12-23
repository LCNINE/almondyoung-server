import { auditWindow, newHyosungReceiptId, receiptTypeFromNumber, splitVat } from './hyosung-receipt-values';

describe('hyosung-receipt-values', () => {
  it('총액을 공급가액과 부가세로 나눈다', () => {
    expect(splitVat(4990)).toEqual({ supplyAmount: 4536, vatAmount: 454, serviceAmount: 0, totalAmount: 4990 });
    expect(splitVat(49900)).toEqual({ supplyAmount: 45364, vatAmount: 4536, serviceAmount: 0, totalAmount: 49900 });
    expect(splitVat(898)).toEqual({ supplyAmount: 816, vatAmount: 82, serviceAmount: 0, totalAmount: 898 });
  });

  it('효성 영수증 번호는 KST 날짜와 행 id 앞 12자다', () => {
    const id = newHyosungReceiptId('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', new Date('2026-12-08T16:00:00Z'));

    expect(id).toBe('202612090193a1b2c3d4');
    expect(id).toMatch(/^[A-Za-z0-9\-_()]{1,20}$/);
  });

  it('10자리 번호는 지출증빙, 그 외는 소득공제다', () => {
    expect(receiptTypeFromNumber('01012345678')).toBe('소득공제');
    expect(receiptTypeFromNumber('1234567890')).toBe('지출증빙');
  });

  it('대사 기간은 오늘을 포함한 KST 14일이다', () => {
    expect(auditWindow(new Date('2026-12-08T21:00:00Z'))).toEqual({ fromYmd: '20261126', toYmd: '20261209' });
    expect(auditWindow(new Date('2026-12-08T14:59:59Z'))).toEqual({ fromYmd: '20261125', toYmd: '20261208' });
  });
});
