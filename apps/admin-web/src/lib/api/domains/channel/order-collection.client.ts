'use client';

import { CHANNEL_ADAPTER_SERVICE_BASE_URL } from '@/const';
import type { CollectedChannel } from '../orders/order-inputs.client';
import { client } from '../../client';

const BASE = `${CHANNEL_ADAPTER_SERVICE_BASE_URL}/adapter/order-collection`;

export interface OrderCollectionStatus {
  channel: CollectedChannel;
  /** 활성 여부를 확인하지 못했으면 null */
  active: boolean | null;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  status: 'never' | 'in_progress' | 'interrupted' | 'success' | 'failed';
  lastErrorMessage: string | null;
  quarantined: number;
}

export type OrderCollectionStartedBy =
  | { kind: 'user'; name?: string }
  | { kind: 'cron' };

export interface OrderCollectionRunResult {
  result: 'accepted' | 'already_running';
  /** already_running 일 때 돌고 있는 주기의 시작 시각. 모르면 없다 */
  runningSince?: string;
  startedBy?: OrderCollectionStartedBy;
}

export const orderCollectionClient = {
  status: async (): Promise<OrderCollectionStatus[]> => {
    const response = await client.get<{ data: OrderCollectionStatus[] }>(
      `${BASE}/status`
    );

    return response.data.data;
  },

  run: async (channel: CollectedChannel): Promise<OrderCollectionRunResult> => {
    const response = await client.post<OrderCollectionRunResult>(
      `${BASE}/${encodeURIComponent(channel)}/run`
    );

    return response.data;
  },
};
