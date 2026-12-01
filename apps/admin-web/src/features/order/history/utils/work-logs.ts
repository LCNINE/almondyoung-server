import { operationTypeLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { operationReasonText } from '@/features/order/fulfillments/detail/operation-reason-text';
import { requestChannelLabel } from '@/features/order/fulfillments/detail/operation-reasons';
import { operationStatusLabel } from '@/features/order/fulfillments/detail/shipment-action-copy';
import {
  cancelRequestFromAmendment,
  cancelRequestLine,
} from '@/lib/api/domains/orders/cancel-request.shape';
import {
  blockerCodes,
  blockerLabel,
  dismissedLabel,
  summarizeDelta,
  type AmendmentRecord,
} from '@/lib/api/domains/orders/sales-order-amendments.shape';
import type {
  SalesOrderBusinessTimelineItemDto,
  SalesOrderShipmentOperationDto,
} from '@/lib/types/dto/orders';
import {
  EFFECT_STATUS_LABELS,
  ENTITY_TYPE_LABELS,
  RELATION_LABELS,
} from './timeline-labels';

export type WorkLog = {
  key: string;
  at: string;
  place: string;
  text: string;
  channel: string;
  operator: string;
  boxes: { id: string; href: string | null }[];
};

// en-CA 는 YYYY-MM-DD 로 쓴다
const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });

const join = (parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join(' · ');

function timelineLog(item: SalesOrderBusinessTimelineItemDto): WorkLog {
  const { refundStatus, adminNote, note } = item.metadata;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const status = text(refundStatus);

  return {
    key: item.id,
    at: item.occurredAt,
    place: ENTITY_TYPE_LABELS[item.linkedEntity.type] ?? '주문',
    text: join([
      RELATION_LABELS[item.relationName]?.label ?? item.relationName,
      status && (EFFECT_STATUS_LABELS[status] ?? status),
      text(adminNote) ?? text(note),
    ]),
    channel: '',
    operator: '',
    boxes: [],
  };
}

function operationLog(
  item: SalesOrderShipmentOperationDto,
  operatorName: (id: string | null) => string
): WorkLog {
  return {
    key: item.operationId,
    at: item.createdAt,
    place: '출고 상자',
    text: join([
      operationTypeLabel(item.type),
      operationStatusLabel(item.status),
      item.otherOrdersInBox ? '합포장 상자' : null,
      operationReasonText(item.type, item.reasonCode, item.reason),
      item.note,
    ]),
    channel: requestChannelLabel(item.requestChannel),
    operator: operatorName(item.operatorId),
    boxes: item.shipmentIds.map((id) => ({
      id,
      href: item.fulfillmentOrderId
        ? `/order/fulfillments/${item.fulfillmentOrderId}?shipmentId=${id}`
        : null,
    })),
  };
}

function amendmentLog(record: AmendmentRecord): WorkLog | null {
  const request = cancelRequestFromAmendment(record);
  const base = {
    key: record.id,
    channel: '',
    operator: '',
    boxes: [],
  };

  if (request) {
    return {
      ...base,
      at: request.requestedAt,
      place: '취소 요청',
      text: cancelRequestLine(request),
    };
  }

  if (record.origin !== 'channel' || record.status === 'superseded') {
    return null;
  }

  const deltas = record.deltas.map((delta) =>
    delta.outcome === 'pending' && record.status === 'pending'
      ? join([
          summarizeDelta(delta),
          blockerCodes(delta).map(blockerLabel).join(', '),
        ])
      : summarizeDelta(delta)
  );

  return {
    ...base,
    at: record.occurredAt,
    place: '채널 변경',
    text: join([
      record.status === 'dismissed' ? dismissedLabel(record) : null,
      deltas.join(', '),
    ]),
  };
}

/** 주문 입력부터 시간 순으로 늘어놓은 작업 기록 */
export function workLogsOf({
  orderDate,
  timeline,
  operations,
  amendments,
  operatorName,
}: {
  orderDate: string;
  timeline: SalesOrderBusinessTimelineItemDto[];
  operations: SalesOrderShipmentOperationDto[];
  amendments: AmendmentRecord[];
  operatorName: (id: string | null) => string;
}): WorkLog[] {
  const entered: WorkLog = {
    key: 'entered',
    at: orderDate,
    place: '주문',
    text: '주문 접수',
    channel: '',
    operator: '',
    boxes: [],
  };

  return [
    entered,
    ...timeline.map(timelineLog),
    ...operations.map((item) => operationLog(item, operatorName)),
    ...amendments.flatMap((record) => amendmentLog(record) ?? []),
  ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

/** 기간 안의 최근 기록 limit 개 */
export function filterWorkLogs(
  logs: WorkLog[],
  { limit, from, to }: { limit: number; from: string; to: string }
): WorkLog[] {
  const inRange = logs.filter(({ at }) => {
    const day = KST_DAY.format(new Date(at));

    return (!from || day >= from) && (!to || day <= to);
  });

  return inRange.slice(-limit);
}
