import type { CustomerPurchaseRow } from '@/lib/api/domains/analytics/customer-purchases';
import { customerPurchaseCsv, CUSTOMER_PURCHASE_CSV_HEADER } from './customer-purchase-csv';

const row: CustomerPurchaseRow = {
  userId: 'u1',
  loginId: 'alpha',
  username: '=김하나',
  phoneNumber: '+821012345678',
  marketingConsent: true,
  grossAmount: 30000,
  refundedAmount: 5000,
  netAmount: 25000,
  orderCount: 2,
  averageOrderValue: 12500,
  purchaseDays: 2,
  isRepeatCustomer: true,
  averageRepurchaseCycleDays: 10,
  firstPurchaseOn: '2026-01-01',
  lastPurchaseOn: '2026-01-11',
  daysSinceLastPurchase: 20,
};

describe('customerPurchaseCsv', () => {
  it('writes the same columns as the customer purchase export plus marketing consent', () => {
    expect(CUSTOMER_PURCHASE_CSV_HEADER).toEqual([
      '이름',
      '로그인아이디',
      '전화번호',
      '누적구매액',
      '환불액',
      '순구매액',
      '구매횟수',
      '구매일수',
      '객단가',
      '첫구매일',
      '마지막구매일',
      '마지막구매후경과일',
      '재구매여부',
      '평균재구매주기일',
      '마케팅수신동의',
    ]);
  });

  it('formats the phone number, neutralizes a formula-like name and keeps amounts numeric', () => {
    const lines = customerPurchaseCsv([row]).split('\r\n');

    expect(lines[1]).toBe("'=김하나,alpha,010-1234-5678,30000,5000,25000,2,2,12500,2026-01-01,2026-01-11,20,Y,10,Y");
  });

  it('leaves the cycle empty for a one-day buyer and writes N for no consent', () => {
    const lines = customerPurchaseCsv([
      { ...row, username: '이둘', phoneNumber: null, isRepeatCustomer: false, averageRepurchaseCycleDays: null, marketingConsent: false },
    ]).split('\r\n');

    expect(lines[1].endsWith(',N,,N')).toBe(true);
    expect(lines[1].startsWith('이둘,alpha,,')).toBe(true);
  });
});
