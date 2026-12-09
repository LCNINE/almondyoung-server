'use client';

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface SellmateWaybillRow {
  line: number;
  orderNo: string;
  carrier: string;
  trackingNo: string;
}

export type SellmateWaybillVerdict = 'attach' | 'unchanged' | 'error';

export type SellmateWaybillErrorCode =
  | 'ORDER_NO_UNREADABLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_CANCELLED'
  | 'TRACKING_MISSING'
  | 'CARRIER_UNKNOWN'
  | 'TRACKING_TAKEN'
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
};
