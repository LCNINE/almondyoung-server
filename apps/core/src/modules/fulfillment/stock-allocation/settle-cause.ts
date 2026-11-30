/**
 * 재고 배정을 다시 맞춘 까닭 (설계 §4). 맞추기가 푼 예약 행의 `state_reason` 에 남는다 —
 * «왜 이 주문이 재고를 잃었나»를 행에서 거꾸로 찾을 수 있게.
 */
export type SettleCause =
  | { kind: 'ledger'; eventId: string }
  /** 줄·상자 변경. operation 예: 'open','amend','split','cancel','return-to-draft' */
  | { kind: 'shipment'; operation: string; shipmentId: string }
  | { kind: 'tier-change'; changeId: string }
  | { kind: 'bulk'; runId: string };

/** `stock_reservations.state_reason` 의 길이 */
const STATE_REASON_MAX = 128;

function idOf(cause: SettleCause): string {
  switch (cause.kind) {
    case 'ledger':
      return cause.eventId;
    case 'shipment':
      return `${cause.operation}:${cause.shipmentId}`;
    case 'tier-change':
      return cause.changeId;
    case 'bulk':
      return cause.runId;
  }
}

/** `alloc:<kind>:<id>` — 128자 안. 예: alloc:tier-change:<uuid> */
export function stateReasonOf(cause: SettleCause): string {
  return `alloc:${cause.kind}:${idOf(cause)}`.slice(0, STATE_REASON_MAX);
}
