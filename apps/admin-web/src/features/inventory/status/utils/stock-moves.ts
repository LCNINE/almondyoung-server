import type { StockHistoryDto } from '@/lib/types/dto/inventory';

export type StockMove = {
  event: StockHistoryDto;
  change: number;
  left: number | null;
};

export const TRANSITION_LABELS: Record<string, string> = {
  RECEIVE: '입고',
  SHIP: '출고',
  MOVE: '이동',
  MARK_DEFECT: '불량 지정',
  REWORK_GOOD: '양품화',
  SCRAP: '폐기',
  ADJUST_UP: '조정(증가)',
  ADJUST_DOWN: '조정(감소)',
  RETURN_RECEIVE: '반품 입고',
  RETURN_ACCEPT: '반품 양품',
  RETURN_REJECT: '반품 불량',
};

function changeOf(event: StockHistoryDto, warehouseId: string): number {
  const comesIn =
    event.toWarehouseId === warehouseId && event.toState === 'ON_HAND';
  const goesOut =
    event.fromWarehouseId === warehouseId && event.fromState === 'ON_HAND';

  if (comesIn === goesOut) return 0;

  return comesIn ? event.quantity : -event.quantity;
}

const byTime = (a: StockHistoryDto, b: StockHistoryDto) =>
  Date.parse(a.occurredAt) - Date.parse(b.occurredAt) ||
  Date.parse(a.recordedAt) - Date.parse(b.recordedAt);

export function stockMoves(
  history: StockHistoryDto[],
  warehouseId: string,
  onHand: number | null
): StockMove[] {
  const rows = [...history]
    .sort(byTime)
    .reverse()
    .map((event) => ({ event, change: changeOf(event, warehouseId) }))
    .filter((row) => row.change !== 0);
  let left = onHand;

  return rows.map(({ event, change }, index) => {
    const newer = rows[index - 1]?.event;
    const orderUnknown = !!newer && byTime(event, newer) === 0;
    const now = left;

    if (left !== null) left = left - change < 0 ? null : left - change;

    return { event, change, left: orderUnknown ? null : now };
  });
}

export function moveMemo({
  reason,
  reversalOfEventId,
}: Pick<StockHistoryDto, 'reason' | 'reversalOfEventId'>): string {
  if (!reversalOfEventId) return reason || '-';

  const why = (reason ?? '').replace(/^REVERSAL of [0-9a-f-]+:?\s*/i, '');

  return why ? `취소 기록 · ${why}` : '취소 기록';
}
