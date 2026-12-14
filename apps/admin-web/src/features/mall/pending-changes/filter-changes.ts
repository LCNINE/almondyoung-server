import {
  blockerCodes,
  type AmendmentDelta,
  type AmendmentListItem,
} from '@/lib/api/domains/orders/sales-order-amendments.shape';

export const DELTA_TYPE_LABELS: Record<string, string> = {
  shipping_address_change: '배송지 변경',
  quantity_correction: '수량 변경',
  add_product: '상품 추가',
  replace_product: '상품 교체',
  amount_correction: '단가 변경',
  unmatched_line: '라인 식별 불가',
};

export function deltaTypeLabel(type: unknown): string {
  return typeof type === 'string' ? (DELTA_TYPE_LABELS[type] ?? type) : '-';
}

/** 반영을 막은 델타. 그런 델타가 없는 행(옛 기록)은 전부를 보여 준다. */
export function blockedDeltas(row: AmendmentListItem): AmendmentDelta[] {
  const pending = row.deltas.filter((delta) => delta.outcome === 'pending');

  return pending.length > 0 ? pending : row.deltas;
}

export type ChangeFilter = {
  salesChannel?: string;
  deltaType?: string;
  blocker?: string;
  /** KST 달력일 YYYY-MM-DD, 그날 포함 */
  from?: string;
  to?: string;
  orderNo?: string;
};

const KST_DATE = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });

// ponytail: 서버가 한 번에 주는 200건 안에서만 거른다. 대기가 200건을 넘기 시작하면 서버 조건으로 옮긴다.
export function filterChanges(
  items: AmendmentListItem[],
  filter: ChangeFilter
): AmendmentListItem[] {
  const orderNo = filter.orderNo?.trim();

  return items.filter((row) => {
    const deltas = blockedDeltas(row);
    const day = KST_DATE.format(new Date(row.occurredAt));

    if (filter.salesChannel && row.salesChannel !== filter.salesChannel)
      return false;
    if (
      filter.deltaType &&
      !deltas.some((delta) => delta.type === filter.deltaType)
    )
      return false;
    if (
      filter.blocker &&
      !deltas.some((delta) =>
        blockerCodes(delta).includes(filter.blocker ?? '')
      )
    )
      return false;
    if (filter.from && day < filter.from) return false;
    if (filter.to && day > filter.to) return false;
    if (
      orderNo &&
      ![row.displayOrderNo, row.channelOrderId].some((value) =>
        value?.includes(orderNo)
      )
    )
      return false;

    return true;
  });
}
