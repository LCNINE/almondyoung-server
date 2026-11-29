import { canonicalFulfillmentRequestHash } from '../services/fulfillment-command.service';
import type { TierChangePreview, TierChangeRequest } from './tier-change.preview';

const compareText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * 미리 본 것과 적용할 것이 같은지 견줄 토큰 — 요청과 boxes 의 줄별 from→to 의 정렬된 JSON sha256.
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
  });
}
