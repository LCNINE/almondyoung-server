'use client';

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface SellmateWaybillRowItem {
  productName: string;
  option: string;
  quantity: number;
}

export interface SellmateWaybillRow {
  line: number;
  orderNo: string;
  carrier: string;
  trackingNo: string;
  /** 이 송장에 담긴 상품. 파일에서 읽지 못하면 보내지 않는다 */
  items?: SellmateWaybillRowItem[];
}

export type SellmateWaybillVerdict = 'attach' | 'unchanged' | 'error';

export type SellmateWaybillErrorCode =
  | 'ORDER_NO_UNREADABLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_CANCELLED'
  | 'TRACKING_MISSING'
  | 'CARRIER_UNKNOWN'
  | 'ORDER_HAS_WMS_WAYBILL'
  | 'TRACKING_VOIDED'
  | 'TRACKING_IN_WMS';

export interface SellmateWaybillCounts {
  orders: number;
  waybills: number;
  attach: number;
  unchanged: number;
  error: number;
}

export interface SellmateWaybillPreview {
  counts: SellmateWaybillCounts;
  rows: Array<
    SellmateWaybillRow & {
      verdict: SellmateWaybillVerdict;
      error: SellmateWaybillErrorCode | null;
    }
  >;
}

export interface SellmateWaybillApplied {
  uploadId: string;
  counts: SellmateWaybillCounts;
  /** 담긴 상품을 알 수 없는 송장 수 */
  unknownItemWaybills: number;
}

export interface SellmateWaybillUploadLog {
  id: string;
  fileName: string;
  uploadedByName: string | null;
  orderCount: number;
  waybillCount: number;
  errorCount: number;
  createdAt: string;
}

export interface SellmateWaybillUpload {
  fileName: string;
  rows: SellmateWaybillRow[];
}

export type SellmateWaybillCorrectionKind = 'void' | 'restore' | 'replace' | 'reassign';

export interface SellmateWaybillCorrectionRequest {
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  /** 교체: 새 번호 */
  trackingNo?: string;
  /** 교체: 새 택배사 이름(비우면 그대로) */
  carrier?: string;
  /** 옮기기: 받을 주문번호 */
  orderNo?: string;
  reason: string;
}

export interface SellmateWaybillCorrectionResult {
  correctionId: string;
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  newWaybillId: string | null;
  replayed: boolean;
}

export interface SellmateWaybillCorrectionLog {
  id: string;
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  newWaybillId: string | null;
  fromSalesOrderId: string;
  toSalesOrderId: string | null;
  fromCarrier: string;
  fromTrackingNo: string;
  toCarrier: string | null;
  toTrackingNo: string | null;
  reason: string;
  actorName: string | null;
  createdAt: string;
}

export interface SellmateOrderWaybills {
  waybills: Array<{
    id: string;
    carrier: string;
    trackingNo: string;
    createdAt: string;
    voidedAt: string | null;
  }>;
  corrections: Array<
    SellmateWaybillCorrectionLog & {
      /** 고객 주문번호(display). 옛 응답엔 없다 */
      fromOrderNo?: string | null;
      toOrderNo?: string | null;
    }
  >;
}

const BASE = `${ALMONDYOUNG_API_BASE_URL}/sellmate-waybills`;

export const sellmateWaybillsClient = {
  preview: async (
    body: SellmateWaybillUpload
  ): Promise<SellmateWaybillPreview> => {
    const res = await client.post(`${BASE}/preview`, body);

    return res.data;
  },

  apply: async (
    body: SellmateWaybillUpload
  ): Promise<SellmateWaybillApplied> => {
    const res = await client.post(`${BASE}/apply`, body);

    return res.data;
  },

  uploads: async (): Promise<SellmateWaybillUploadLog[]> => {
    const res = await client.get(`${BASE}/uploads`);

    return res.data;
  },

  /** 요청 키는 헤더로만 보낸다 — 응답을 못 받았으면 같은 키로 다시 보내 결과를 확정한다 */
  correct: async (
    body: SellmateWaybillCorrectionRequest,
    idempotencyKey: string
  ): Promise<SellmateWaybillCorrectionResult> => {
    const res = await client.post(`${BASE}/corrections`, body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });

    return res.data;
  },

  orderWaybills: async (salesOrderId: string): Promise<SellmateOrderWaybills> => {
    const res = await client.get(`${BASE}/orders/${salesOrderId}`);

    return res.data;
  },
};
