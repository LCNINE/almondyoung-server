import { canonicalFulfillmentRequestHash } from '../fulfillment/services/fulfillment-command.service';
import type { OrderEditInput, OrderEditKind } from './order-edit.types';

/**
 * 미리보기 토큰 — 편집 종류·주문·편집 인자·처리기 지문을 키 정렬 JSON 으로 묶은 sha256(hex 64자).
 * 편집 인자를 담는 것은 «본 것을 적용한다»(설계 §5.2) — A 를 미리 보고 그 토큰으로 B 를 적용할 수 없다.
 * 적용은 같은 트랜잭션에서 지문을 다시 계산해 이 값과 비교한다. 순위 변경 토큰(`tier-change.token.ts`)과 같은 모양.
 */
export function orderEditToken(input: {
  kind: OrderEditKind;
  salesOrderId: string;
  edit: OrderEditInput;
  fingerprint: unknown;
}): string {
  return canonicalFulfillmentRequestHash({
    kind: input.kind,
    salesOrderId: input.salesOrderId,
    edit: input.edit,
    fingerprint: input.fingerprint,
  });
}
