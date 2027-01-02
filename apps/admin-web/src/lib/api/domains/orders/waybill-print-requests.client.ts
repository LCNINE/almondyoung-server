'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

const BASE = ALMONDYOUNG_API_BASE_URL;
// 서버가 한 번에 받는 상자 수
const LATEST_CHUNK = 50;

export interface WaybillPrintRequest {
  id: string;
  shipmentId: string;
  /** 상자의 지금 송장번호 */
  trackingNo: string | null;
  requestedAt: string;
  /** 창고에서 출력을 누른 횟수 */
  attempts: number;
  lastAttemptAt: string | null;
  /** null 이면 아직 열린 요청. printed 는 창고가 종이를 눈으로 보고 닫은 것이다 */
  outcome: 'printed' | 'not_printed' | 'canceled' | null;
  closedAt: string | null;
}

export const waybillPrintRequestsClient = {
  /** 응답을 못 받았으면 같은 requestKey 로 다시 보낸다 */
  request: async (
    shipmentId: string,
    requestKey: string
  ): Promise<WaybillPrintRequest> => {
    const res = await client.post<WaybillPrintRequest>(
      `${BASE}/shipments/${encodeURIComponent(shipmentId)}/waybill/print-requests`,
      { requestKey }
    );
    return res.data;
  },

  latest: async (
    shipmentIds: readonly string[]
  ): Promise<WaybillPrintRequest[]> => {
    const chunks: string[][] = [];
    for (let i = 0; i < shipmentIds.length; i += LATEST_CHUNK) {
      chunks.push(shipmentIds.slice(i, i + LATEST_CHUNK));
    }
    const results = await Promise.all(
      chunks.map((ids) =>
        client.get<WaybillPrintRequest[]>(
          `${BASE}/waybill-print-requests/latest?${new URLSearchParams({ shipmentIds: ids.join(',') })}`
        )
      )
    );
    return results.flatMap((res) => res.data);
  },

  cancel: async (id: string): Promise<WaybillPrintRequest> => {
    const res = await client.post<WaybillPrintRequest>(
      `${BASE}/waybill-print-requests/${encodeURIComponent(id)}/cancel`
    );
    return res.data;
  },
};
