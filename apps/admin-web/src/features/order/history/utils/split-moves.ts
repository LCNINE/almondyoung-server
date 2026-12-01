import type { WorkBoxLine } from '@/lib/api/domains/orders/order-work-view.client';
import type { SplitShipmentRequest } from '@/lib/types/dto/fulfillment';

/** 입력 수량을 나누기 요청으로 바꾼다. 상자가 비거나 줄 수량을 넘으면 거절 */
export function splitMovesOf(
  lines: WorkBoxLine[],
  qty: Record<string, string>,
  boxTotal: number
): { moves: SplitShipmentRequest['moves'] } | { error: string } {
  const moves: SplitShipmentRequest['moves'] = [];
  let total = 0;

  for (const line of lines) {
    const text = (qty[line.shipmentLineId] ?? '').trim() || '0';

    if (!/^\d+$/.test(text) || Number(text) > line.qty) {
      return { error: '현재 수량 안에서 숫자로 입력해 주세요.' };
    }

    const move = Number(text);

    if (move === 0) {
      continue;
    }

    total += move;
    moves.push({
      shipmentLineId: line.shipmentLineId,
      expectedLineVersion: line.lineVersion,
      qty: move,
    });
  }

  if (total === 0) {
    return { error: '새 상자로 보낼 수량을 입력해 주세요.' };
  }

  return total >= boxTotal
    ? { error: '원래 상자에 1개 이상 남아야 합니다.' }
    : { moves };
}
