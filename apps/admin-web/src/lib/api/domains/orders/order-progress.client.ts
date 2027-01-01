'use client';

// src/lib/api/domains/orders/order-progress.client.ts
// 정체 보드 — 응답 정형은 ./order-progress.shape 가 한다.

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import { toOrderShortage, toProgressPage, toProgressSummary } from './order-progress.shape';
import type { ProgressPage, ProgressSummary, ReserveShortageView } from './order-progress.shape';

export type OrderProgressListParams = {
  stage: string;
  state?: string;
  stuck?: boolean;
  followUpDue?: boolean;
  channel?: string;
  sort?: 'dwell' | 'ordered';
  limit?: number;
  cursor?: string;
};

export const orderProgressClient = {
  summary: async (): Promise<ProgressSummary> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/order-progress/summary`
    );
    return toProgressSummary(response.data);
  },
  list: async (params: OrderProgressListParams): Promise<ProgressPage> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/order-progress/orders`,
      { params }
    );
    return toProgressPage(response.data);
  },
  shortage: async (salesOrderId: string): Promise<ReserveShortageView | null> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/order-progress/orders/${encodeURIComponent(salesOrderId)}/reserve-shortage`
    );
    return toOrderShortage(response.data);
  },
  recheckWalletRefund: async (salesOrderId: string): Promise<void> => {
    await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/${encodeURIComponent(salesOrderId)}/recheck-wallet-refund`
    );
  },
  recheckAllWalletRefunds: async (): Promise<{ queued: number }> => {
    const response = await client.post(`${ALMONDYOUNG_API_BASE_URL}/admin/sales-orders/recheck-wallet-refunds`);
    const queued: unknown = Reflect.get(response.data ?? {}, 'queued');
    if (typeof queued !== 'number' || !Number.isSafeInteger(queued) || queued < 0) {
      throw new Error('결제 재확인 결과를 읽지 못했습니다.');
    }
    return { queued };
  },
};
