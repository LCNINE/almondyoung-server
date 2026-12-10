import type { CustomerPurchaseRow } from '@/lib/api/domains/analytics/customer-purchases';
import { buildCsv } from '@/lib/csv/build-csv';
import { formatPhoneNumber } from '@/lib/utils/phone';

export const CUSTOMER_PURCHASE_CSV_HEADER = [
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
] as const;

export function customerPurchaseCsv(rows: readonly CustomerPurchaseRow[]): string {
  return buildCsv(
    CUSTOMER_PURCHASE_CSV_HEADER,
    rows.map((r) => [
      r.username,
      r.loginId,
      formatPhoneNumber(r.phoneNumber) || null,
      r.grossAmount,
      r.refundedAmount,
      r.netAmount,
      r.orderCount,
      r.purchaseDays,
      r.averageOrderValue,
      r.firstPurchaseOn,
      r.lastPurchaseOn,
      r.daysSinceLastPurchase,
      r.isRepeatCustomer ? 'Y' : 'N',
      r.averageRepurchaseCycleDays,
      r.marketingConsent ? 'Y' : 'N',
    ]),
  );
}
