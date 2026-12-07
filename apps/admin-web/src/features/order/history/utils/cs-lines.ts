import {
  cancelRequestOnLine,
  settlementLabel,
} from '@/lib/api/domains/orders/cancel-request.shape';
import type {
  CsRecord,
  CsRecordType,
} from '@/lib/api/domains/orders/order-work-view.client';
import { memoPreview } from './memo-preview';
import type { WorkRow } from './work-rows';

export type CsLine = {
  key: string;
  text: string;
  done: boolean;
  at?: string;
  actorId?: string | null;
  note?: string;
};

export const CS_TYPE_LABEL: Record<CsRecordType, string> = {
  consult: '01.일반상담',
  exchange: '03.교환',
  cancel_before: '05.발송전취소',
  return: '06.발송후반품',
  cancel_after: '발송후취소',
  soldout: '12.품절취소',
  product_change: '13.상품변경',
  address: '배송지수정',
  order_edit: '주문수정',
  waybill_change: '송장변경',
};

const CANCEL_TYPES: readonly CsRecordType[] = [
  'cancel_before',
  'cancel_after',
  'soldout',
];

const isCancel = (record: CsRecord) => CANCEL_TYPES.includes(record.type);

const statusText = (label: string, done: boolean) =>
  `-${label}${done ? '처리완료' : '미처리'}`;

/** 이 줄에 걸린 기록. 줄을 가리키지 않는 기록은 주문의 모든 줄에 걸린다 */
export function csRecordsOf(row: WorkRow): CsRecord[] {
  const boxId = row.box?.shipmentId;

  return (row.work?.csRecords ?? []).filter(
    (r) =>
      (r.salesOrderLineId === null || r.salesOrderLineId === row.lineId) &&
      // 상자가 없어진 줄(전량 취소)은 어느 상자였는지 가릴 수 없어 그대로 보인다
      (r.shipmentIds === null ||
        boxId === undefined ||
        r.shipmentIds.includes(boxId))
  );
}

/** 지금 처리할 환불이 걸린 줄인가. 환불 기록에 줄이 없으면 주문의 첫 줄에서 처리한다 */
export function isRefundRow(row: WorkRow, first: WorkRow): boolean {
  if (row.repeated) {
    return false;
  }

  return first.refundLineIds
    ? first.refundLineIds.includes(row.lineId)
    : row.isFirstOfOrder;
}

function refundLine(row: WorkRow, first: WorkRow): CsLine | null {
  if (!isRefundRow(row, first)) {
    return null;
  }

  const line = (text: string, done: boolean) => ({ key: 'refund', text, done });

  if (first.refundNeedsBalanceReconciliation) {
    return line('-환불 잔액 확인 미처리', false);
  }

  switch (first.refundStatus) {
    case 'failed':
    case 'manual_pending':
      return line('-환불미처리', false);
    case 'requested':
    case 'pending':
      return line('-환불처리중', false);
    case 'succeeded':
      return line('-환불처리완료', true);
    case 'waived':
      return line('-환불안함처리완료', true);
    default:
      return null;
  }
}

function cancelLine(row: WorkRow): CsLine | null {
  const request = row.cancelRequest;
  const line = (text: string, done = false) => ({ key: 'cancel', text, done });

  if (row.warehouseCancelPendingQty > 0) {
    return line('-취소 상자 빼기 미처리');
  }

  if (request?.status === 'settling') {
    const onLine = cancelRequestOnLine(request, row.lineId, row.isFirstOfOrder);

    return onLine && !row.repeated
      ? line(
          `-취소 ${request.settlement ? settlementLabel(request.settlement) : '환불 처리 중'}`
        )
      : null;
  }

  if (row.orderStatus === 'cancelled') {
    return csRecordsOf(row).some(isCancel) || row.repeated
      ? null
      : line(statusText(CS_TYPE_LABEL.cancel_before, true), true);
  }

  return request?.status === 'rejected' && row.isFirstOfOrder
    ? line('-취소요청 실패')
    : null;
}

const ROLE_LABEL: Record<string, string> = {
  admin: '관리자',
  customer: '고객',
  channel: '판매처',
  system: '자동',
};

/** 취소 기록의 처리자는 직원 id 가 아니라 역할로 남는다 */
export const csActorText = (
  actorId: string | null | undefined,
  operatorName: (id: string | null | undefined) => string
) => (actorId && ROLE_LABEL[actorId]) || operatorName(actorId);

/** C/S상태 칸에 보일 줄. first 는 환불 상태를 든 주문의 첫 줄 */
export function csLinesOf(
  row: WorkRow,
  first: WorkRow,
  needsBankAccount: boolean
): CsLine[] {
  const records = csRecordsOf(row).map((r) => ({
    key: r.key,
    text: statusText(CS_TYPE_LABEL[r.type], r.done),
    done: r.done,
    at: r.at,
    actorId: r.actorId,
    note: r.note ?? undefined,
  }));
  const preview = memoPreview(row.memo);
  const extra = [
    cancelLine(row),
    needsBankAccount
      ? { key: 'bank', text: '-환불계좌미처리', done: false }
      : refundLine(row, first),
    row.isFirstOfOrder && preview
      ? { key: 'memo', text: `-메모 : ${preview}`, done: true, note: row.memo }
      : null,
  ];

  return [...records, ...extra.filter((line) => line !== null)];
}
