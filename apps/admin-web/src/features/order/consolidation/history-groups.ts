import type { WorkRow } from '../history/utils/work-rows';

export type HistoryGroup = {
  key: string;
  rows: WorkRow[];
  orderCount: number;
  shaded: boolean;
  sharesBoxElsewhere: boolean;
};

export function groupHistoryRows(rows: readonly WorkRow[]): HistoryGroup[] {
  const byKey = new Map<string, WorkRow[]>();

  for (const row of rows) {
    const key = row.box?.shipmentId ?? `order:${row.orderId}`;
    const bucket = byKey.get(key);

    if (bucket) {
      bucket.push(row);
    } else {
      byKey.set(key, [row]);
    }
  }

  return [...byKey.entries()].map(([key, members], index) => {
    const orderCount = new Set(members.map((r) => r.orderId)).size;

    return {
      key,
      rows: members,
      orderCount,
      shaded: index % 2 === 1,
      sharesBoxElsewhere:
        orderCount === 1 && members[0].box?.otherOrders === true,
    };
  });
}
