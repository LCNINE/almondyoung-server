export const CONTACT_REASON_OPTIONS = [
  { value: 'product_stock', label: '상품·재고 문의' },
  { value: 'order_change', label: '주문 내용 변경' },
  { value: 'shipping', label: '출고·배송 문의' },
  { value: 'cancel_refund', label: '취소·환불' },
  { value: 'return_exchange', label: '반품·교환' },
  { value: 'received_item_issue', label: '받은 상품 문제' },
  { value: 'payment_receipt', label: '결제·증빙 문의' },
  { value: 'other', label: '기타 상담' },
] as const;

export type CsContactReason = (typeof CONTACT_REASON_OPTIONS)[number]['value'];
export type DisplayContactReason = CsContactReason | 'unrecognized' | null;

export function isCsContactReason(value: unknown): value is CsContactReason {
  return CONTACT_REASON_OPTIONS.some((option) => option.value === value);
}

export function displayContactReason(value: unknown): DisplayContactReason {
  if (value === null || value === undefined) return null;
  return isCsContactReason(value) ? value : 'unrecognized';
}

export function contactReasonLabel(value: DisplayContactReason): string {
  if (value === 'unrecognized') return '알 수 없는 사유';

  return (
    CONTACT_REASON_OPTIONS.find((option) => option.value === value)?.label ??
    '사유 없음'
  );
}
