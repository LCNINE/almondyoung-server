'use client';

// 택배사 접수 대사 — 우리는 출고했는데 택배사는 어떻게 알고 있는지

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export type CarrierAttentionKind =
  | 'recalled_but_moving'
  | 'invalid_waybill'
  | 'canceled'
  | 'pickup_missed'
  | 'undeliverable'
  | 'not_applied'
  | 'no_scan'
  | 'unverified'
  | 'poll_ended';

export interface CarrierTrackingConfirmation {
  id: string;
  kind: string;
  outcome: 'wait' | 'closed';
  resumeAt: string | null;
  note: string;
  actorId: string;
  createdAt: string;
}

export interface CarrierTrackingItem {
  dispatchAttemptId: string;
  attemptNo: number;
  shipmentId: string;
  carrier: string;
  trackingNo: string;
  orders: { salesOrderId: string; orderNo: string; channelOrderId: string }[];
  kind: CarrierAttentionKind | null;
  raised: boolean;
  accepted: boolean;
  recalled: boolean;
  dispatchedAt: string;
  dueAt: string;
  attemptedAt: string | null;
  answeredAt: string | null;
  lastOutcome: 'scans' | 'no_scan' | 'rejected' | 'unknown' | null;
  scan: {
    code: string;
    status: string;
    at: string;
    location: string | null;
    reason: string | null;
  } | null;
  scanKey: string;
  confirmations: CarrierTrackingConfirmation[];
}

export interface CarrierTrackingSummary {
  attention: number;
  polling: { lastAnsweredAt: string | null; failing: boolean };
}

export interface CarrierTrackingBox {
  orderDate: string;
  salesChannel: string;
  ordererName: string | null;
  recipientName: string | null;
  products: { name: string; option: string; quantity: number }[];
}

export interface CarrierTrackingAttentionItem extends CarrierTrackingItem {
  box: CarrierTrackingBox | null;
}

export interface CarrierTrackingAttention extends CarrierTrackingSummary {
  waiting: number;
  items: CarrierTrackingAttentionItem[];
}

export interface ConfirmCarrierTrackingRequest {
  outcome: 'wait' | 'closed';
  note: string;
  expectedKind: CarrierAttentionKind;
  expectedScanKey: string;
  expectedConfirmationId: string | null;
}

export interface ConsignmentWaybillRow {
  dispatchAttemptId: string;
  attemptNo: number;
  shipmentId: string;
  shipmentStatus: string;
  carrier: string;
  carrierName: string;
  trackingNo: string;
  dispatchedAt: string;
  number: {
    state: 'current' | 'old';
    reason?: 'recalled' | 'waybill_not_used';
  };
  pickup: 'scanned' | 'unknown';
  /** 택배사가 마지막으로 답한 시각. null 이면 아직 답을 받지 못했다 */
  carrierAnsweredAt: string | null;
}

/** 업체에 알린 수단 */
export type ConsignmentHandoverMethod =
  | 'excel'
  | 'messenger'
  | 'email'
  | 'phone'
  | 'other';

/** 업체에 번호를 알렸거나(handover) 알렸던 번호가 무효라고 알렸다(revoke)는 기록 */
export interface ConsignmentHandoverRecord {
  dispatchAttemptId: string;
  trackingNo: string;
  handedOverAt: string;
  /** 기록한 관리자 계정 id */
  recordedBy: string;
  method: ConsignmentHandoverMethod;
  kind: 'handover' | 'revoke';
}

/** 업체에 알린 기록으로 본 전달 상태 — 서버가 정한다 */
export type ConsignmentHandoverState =
  | { state: 'undetermined' }
  | { state: 'not_handed' }
  | { state: 'handed'; last: ConsignmentHandoverRecord }
  | { state: 'correction_needed'; lastOld: ConsignmentHandoverRecord }
  | { state: 'handed_number_invalid'; lastOld: ConsignmentHandoverRecord }
  | { state: 'revoked'; last: ConsignmentHandoverRecord };

export interface ConsignmentSameOrderHandover {
  shipmentId: string;
  trackingNo: string;
  handedOverAt: string;
  /** 그 번호가 지금도 어느 상자의 알릴 번호인가 */
  numberNowValid: boolean;
}

/** 상자 하나의 업무 판정 — 서버가 정한다. 화면은 다시 계산하지 않는다 */
export interface ConsignmentShipmentSummary {
  shipmentId: string;
  /** 송장 라벨에 찍히는 주문번호(라벨과 같은 순서) */
  orderNos: string[];
  /** 업체에 알릴 번호를 낸 출고. 정해지지 않으면 null */
  handoverDispatchAttemptId: string | null;
  attention:
    | 'no_current_number'
    | 'number_changed'
    | 'multiple_current_numbers'
    | null;
  handover: ConsignmentHandoverState;
  /** 이 상자 주문을 다른 상자 번호로 알린 기록 */
  sameOrderHandovers: ConsignmentSameOrderHandover[];
  sameOrderHandoversTruncated: boolean;
}

export interface ConsignmentMixedShipment {
  shipmentId: string;
  reason: 'mixed_holder' | 'mixed_mode';
}

export interface ConsignmentWaybillPage {
  rows: ConsignmentWaybillRow[];
  shipments: ConsignmentShipmentSummary[];
  mixed: ConsignmentMixedShipment[];
  total: number;
  from: string;
  to: string;
  limit: number;
  offset: number;
}

export interface ConsignmentWaybillQuery {
  holderId: string;
  from: string;
  to: string;
  limit: number;
  offset: number;
  /** 기간 안에서 다시 확인할 상자(번호가 바뀜·현재 번호 없음)만 */
  needsCheck: boolean;
}

export interface RecordConsignmentHandoverRequest {
  holderId: string;
  dispatchAttemptIds: string[];
  method: ConsignmentHandoverMethod;
}

export interface ConsignmentHandoverResult {
  recorded: number;
  handedOverAt: string;
  /** 같은 번호를 앞서 기록한 사람마다 가장 늦은 기록 */
  previouslyRecorded: {
    dispatchAttemptId: string;
    recordedBy: string;
    handedOverAt: string;
  }[];
}

export interface RecordConsignmentRevocationRequest {
  holderId: string;
  shipmentIds: string[];
  method: ConsignmentHandoverMethod;
}

export interface ConsignmentRevocationResult {
  /** 새로 남긴 무효 알림 수. 다른 담당자가 이미 남긴 상자는 세지 않는다 */
  revoked: number;
  revokedAt: string;
  previouslyRevoked: {
    shipmentId: string;
    dispatchAttemptId: string;
    recordedBy: string;
    handedOverAt: string;
    method: ConsignmentHandoverMethod;
  }[];
}

const BASE = `${ALMONDYOUNG_API_BASE_URL}/carrier-tracking`;
const holderPath = (id: string) => `${BASE}/holders/${encodeURIComponent(id)}`;
const attemptPath = (id: string) =>
  `${BASE}/attempts/${encodeURIComponent(id)}`;

export const carrierTrackingClient = {
  summary: async (): Promise<CarrierTrackingSummary> =>
    (await client.get(`${BASE}/attention/summary`)).data,

  attention: async (): Promise<CarrierTrackingAttention> =>
    (await client.get(`${BASE}/attention`)).data,

  shipment: async (
    shipmentId: string
  ): Promise<{ items: CarrierTrackingItem[] }> =>
    (await client.get(`${BASE}/shipments/${encodeURIComponent(shipmentId)}`))
      .data,

  holderWaybills: async ({
    holderId,
    ...page
  }: ConsignmentWaybillQuery): Promise<ConsignmentWaybillPage> => {
    const params = new URLSearchParams({
      from: page.from,
      to: page.to,
      limit: String(page.limit),
      offset: String(page.offset),
    });

    if (page.needsCheck) params.set('needsCheck', 'true');

    return (await client.get(`${holderPath(holderId)}/waybills?${params}`))
      .data;
  },

  recheck: async (
    dispatchAttemptId: string
  ): Promise<{ items: CarrierTrackingItem[] }> =>
    (await client.post(`${attemptPath(dispatchAttemptId)}/checks`)).data,

  confirm: async (
    dispatchAttemptId: string,
    data: ConfirmCarrierTrackingRequest,
    idempotencyKey: string
  ): Promise<{ confirmationId: string; resumeAt: string | null }> =>
    (
      await client.post(
        `${attemptPath(dispatchAttemptId)}/confirmations`,
        data,
        { headers: { 'Idempotency-Key': idempotencyKey } }
      )
    ).data,

  recordHandover: async (
    { holderId, ...data }: RecordConsignmentHandoverRequest,
    idempotencyKey: string
  ): Promise<ConsignmentHandoverResult> =>
    (
      await client.post(`${holderPath(holderId)}/handovers`, data, {
        headers: { 'Idempotency-Key': idempotencyKey },
      })
    ).data,

  recordRevocation: async (
    { holderId, ...data }: RecordConsignmentRevocationRequest,
    idempotencyKey: string
  ): Promise<ConsignmentRevocationResult> =>
    (
      await client.post(`${holderPath(holderId)}/revocations`, data, {
        headers: { 'Idempotency-Key': idempotencyKey },
      })
    ).data,
};
