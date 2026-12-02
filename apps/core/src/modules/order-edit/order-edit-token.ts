import { canonicalFulfillmentRequestHash } from '../fulfillment/services/fulfillment-command.service';
import type { OrderEditKind } from './order-edit.types';

/**
 * 미리보기 토큰 — 편집 종류·주문·처리기 지문을 키 정렬 JSON 으로 묶은 sha256(hex 64자).
 * 적용은 같은 트랜잭션에서 지문을 다시 계산해 이 값과 비교한다. 순위 변경 토큰(`tier-change.token.ts`)과 같은 모양.
 */
export function orderEditToken(input: { kind: OrderEditKind; salesOrderId: string; fingerprint: unknown }): string {
  return canonicalFulfillmentRequestHash({
    kind: input.kind,
    salesOrderId: input.salesOrderId,
    fingerprint: input.fingerprint,
  });
}
