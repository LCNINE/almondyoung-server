import { canonicalFulfillmentRequestHash } from '../services/fulfillment-command.service';
import type { TierChangePreview, TierChangeRequest } from './tier-change.preview';

const compareText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * 미리 본 것과 적용할 것이 같은지 견줄 토큰 — 요청, boxes 의 줄별 from→to, 상자마다 «나갈 수 있음» 전후(readyBefore·readyAfter)의
 * 정렬된 JSON sha256. 같은 상자의 다른 SKU 배정이 바뀌어 ready 만 뒤집혀도 다른 토큰이다(설계 §7 — 미리보기가 싣는 정보다).
 * 적용은 잠금 아래에서 다시 계산한 토큰과 견준다. boxes 는 배정이 바뀌는 상자뿐이고 그 상자들은 잠근 묶음 안이다(바뀔 줄의 항목이
 * 잠금 씨앗) — 묶음 잠금이 그 상자의 모든 줄의 예약 행을 쥐므로 다른 맞추기가 ready 판정에 쓰인 다른 SKU 몫을 그 사이에 못 바꾼다.
 * 미리보기 본체가 명령 서비스(Nest·DB)를 끌고 오지 않게 이 파일에 따로 둔다.
 */
export function tierChangeToken(requests: readonly TierChangeRequest[], preview: TierChangePreview): string {
  return canonicalFulfillmentRequestHash({
    requests: requests
      .map((request) => ({ itemId: request.fulfillmentOrderItemId, tier: request.tier }))
      .sort((a, b) => compareText(a.itemId, b.itemId) || compareText(a.tier, b.tier)),
    lines: preview.boxes
      .flatMap((box) => box.lines)
      .map((line) => ({ lineId: line.lineId, from: line.fromQty, to: line.toQty }))
      .sort((a, b) => compareText(a.lineId, b.lineId)),
    boxes: preview.boxes
      .map((box) => ({ shipmentId: box.shipmentId, readyBefore: box.readyBefore, readyAfter: box.readyAfter }))
      .sort((a, b) => compareText(a.shipmentId, b.shipmentId)),
  });
}
