import type {
  WorkBox,
  WorkBoxLine,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { WorkRow } from '../history/utils/work-rows';

export type HistoryGroup = {
  key: string;
  rows: WorkRow[];
  orderCount: number;
  shaded: boolean;
  box: WorkBox | null;
  complete: boolean;
};

export function mergedBoxOf(rows: readonly WorkRow[]): WorkBox | null {
  const head = rows[0]?.box;

  if (!head) {
    return null;
  }

  const lines = new Map<string, WorkBoxLine>();

  for (const row of rows) {
    for (const line of row.box?.lines ?? []) {
      if (!lines.has(line.shipmentLineId)) {
        lines.set(line.shipmentLineId, line);
      }
    }
  }

  return { ...head, lines: [...lines.values()] };
}

export function isWholeBox(box: WorkBox): boolean {
  const packed = box.lines.reduce((sum, line) => sum + line.qty, 0);

  return packed === box.totalQty;
}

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
    const box = mergedBoxOf(members);

    return {
      key,
      rows: members,
      orderCount: new Set(members.map((r) => r.orderId)).size,
      shaded: index % 2 === 1,
      box,
      complete: box === null || isWholeBox(box),
    };
  });
}
