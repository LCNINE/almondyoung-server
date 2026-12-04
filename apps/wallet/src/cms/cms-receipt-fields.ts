export type CmsReceiptFields = { receiptFlag?: 'Y' | 'N'; receiptNumber?: string };

/**
 * 고객이 고른 현금영수증 번호를 효성 회원 정보의 receiptFlag/receiptNumber 로 옮긴다.
 * 값이 없을 때 등록('off')은 발급하지 않고, 수정('keep')은 효성에 있던 설정을 그대로 둔다.
 */
export function cmsReceiptFields(cashReceiptNumber: string | null | undefined, whenMissing: 'off' | 'keep'): CmsReceiptFields {
  if (cashReceiptNumber == null) {
    return whenMissing === 'off' ? { receiptFlag: 'N' } : {};
  }

  if (!cashReceiptNumber) return { receiptFlag: 'N' };

  return { receiptFlag: 'Y', receiptNumber: cashReceiptNumber };
}
