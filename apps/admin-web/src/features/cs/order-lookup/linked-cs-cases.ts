import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';

/** 주문과 직접 연결된 CS 건만 사용한다. 취소·정정과의 간접 링크는 별도 관계다. */
export function linkedCsCaseIds(
  orderId: string,
  timeline: readonly SalesOrderBusinessTimelineItemDto[] | undefined
): string[] {
  const ids = new Set<string>();

  for (const link of timeline ?? []) {
    const sourceIsOrder =
      link.source.type === 'sales_order' && link.source.id === orderId;
    const targetIsOrder =
      link.target.type === 'sales_order' && link.target.id === orderId;
    const other = sourceIsOrder
      ? link.target
      : targetIsOrder
        ? link.source
        : null;

    if (other?.type === 'cs_case' && other.id) {
      ids.add(other.id);
    }
  }

  return [...ids];
}
