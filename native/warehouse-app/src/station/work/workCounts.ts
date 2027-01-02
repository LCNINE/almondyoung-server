import type { BatchLabelState } from '../../domains/outbound/waybillLabel';

export type AttentionItem =
  | { kind: 'cancel' | 'short'; shipmentId: string; trackingNo: string }
  | { kind: 'refill'; count: number }
  /** count 가 null 이면 요청이 있는지 확인하지 못했다 */
  | { kind: 'print'; count: number | null };

export interface WorkCounts {
  outbound: number | null;
  inbound: number | null;
  putaway: number | null;
  returns: number | null;
  attention: AttentionItem[] | null;
  putawayMore: boolean;
  returnsMore: boolean;
}

const byTracking = (a: { trackingNo: string }, b: { trackingNo: string }) =>
  a.trackingNo.localeCompare(b.trackingNo);

export function attentionItems(
  states: readonly BatchLabelState[],
  refillCount: number,
  printCount: number | null
): AttentionItem[] {
  const withdrawing = states.filter((state) => state.state === 'withdrawing');
  const boxOf = (kind: 'cancel' | 'short') => (state: BatchLabelState) => ({
    kind,
    shipmentId: state.shipmentId,
    trackingNo: state.trackingNo ?? '',
  });
  const cancels = states
    .filter((state) => state.cancelPending === true)
    .map(boxOf('cancel'))
    .sort(byTracking);
  const shorts = withdrawing
    .filter((state) => state.cancelPending !== true)
    .map(boxOf('short'))
    .sort(byTracking);
  const refill: AttentionItem[] =
    refillCount > 0 ? [{ kind: 'refill', count: refillCount }] : [];

  const print: AttentionItem[] =
    printCount === 0 ? [] : [{ kind: 'print', count: printCount }];

  return [...cancels, ...shorts, ...refill, ...print];
}
