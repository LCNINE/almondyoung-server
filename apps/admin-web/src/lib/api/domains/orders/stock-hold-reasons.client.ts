'use client';

import type { AxiosRequestConfig } from 'axios';
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';

export interface StockHoldReasons {
  shipmentId: string;
  fulfillmentOrderId: string;
  items: Array<{
    id: string;
    excludedReason: string | null;
    excludedAt: string | null;
  }>;
  order: {
    holdReason: string | null;
    holdUntil: string | null;
    holdSetAt: string | null;
  };
}

/** 사유는 민감한 현재값이다. 화면에서 명시적으로 열 때만 읽고 캐시·자동 재시도를 피한다. */
export async function readStockHoldReasons(
  shipmentId: string,
  fulfillmentOrderId: string,
  signal: AbortSignal
): Promise<StockHoldReasons> {
  const config: AxiosRequestConfig & { retry: number } = {
    signal,
    retry: 0,
    headers: { 'Cache-Control': 'no-store' },
  };
  const response = await client.get<StockHoldReasons>(
    `${ALMONDYOUNG_API_BASE_URL}/shipments/${encodeURIComponent(shipmentId)}/stock-hold/reasons/${encodeURIComponent(fulfillmentOrderId)}`,
    config
  );
  const value = response.data;

  // 상자와 FO가 바뀌는 동안 옛 응답을 새 배지에 붙이지 않는다.
  if (
    value?.shipmentId !== shipmentId ||
    value.fulfillmentOrderId !== fulfillmentOrderId ||
    !Array.isArray(value.items) ||
    !value.items.every(
      (item) =>
        item &&
        typeof item.id === 'string' &&
        (item.excludedReason === null ||
          typeof item.excludedReason === 'string')
    ) ||
    !value.order ||
    typeof value.order !== 'object' ||
    (value.order.holdReason !== null &&
      typeof value.order.holdReason !== 'string')
  ) {
    throw new Error('Invalid stock hold reason response');
  }

  return value;
}
