'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type { IdempotentCommand } from '@/lib/services/orders/idempotency';
import type {
  BulkShipmentResult,
  PreparationWaybillResult,
  OutboundPreparationCounts,
  OutboundPreparationSearch,
  OutboundPreparationSummary,
  PreparationBucket,
} from '@/lib/types/dto/fulfillment';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/outbound-preparation`;

export const outboundPreparationClient = {
  summary: async (
    warehouseId: string,
    page?: { bucket: PreparationBucket; offset: number },
    search: OutboundPreparationSearch = {}
  ): Promise<OutboundPreparationSummary> => {
    const {
      holders = [],
      channels = [],
      orderedFrom,
      orderedTo,
      kind,
      keyword,
    } = search;

    // 받는 분 이름이 주소와 접속 기록에 남지 않게 본문으로 보낸다
    if (keyword) {
      const found = await client.post(`${BASE}/search`, {
        warehouseId,
        ...page,
        ...search,
      });

      return found.data;
    }

    const res = await client.get(BASE, {
      params: {
        warehouseId,
        ...page,
        ...(holders.length > 0 && { holders: holders.join(',') }),
        ...(channels.length > 0 && { channels: channels.join(',') }),
        ...(orderedFrom && { orderedFrom }),
        ...(orderedTo && { orderedTo }),
        ...(kind && { kind }),
      },
    });

    return res.data;
  },

  counts: async (warehouseId: string): Promise<OutboundPreparationCounts> => {
    const res = await client.get(`${BASE}/counts`, { params: { warehouseId } });

    return res.data;
  },

  planMany: async (
    cmd: IdempotentCommand<{ shipmentIds: string[] }>
  ): Promise<BulkShipmentResult> => {
    const res = await client.post(`${BASE}/plans`, cmd.data, {
      headers: { 'Idempotency-Key': cmd.idempotencyKey },
    });

    return res.data;
  },

  issueWaybills: async (
    cmd: IdempotentCommand<{ shipmentIds: string[] }>
  ): Promise<PreparationWaybillResult[]> => {
    const res = await client.post(`${BASE}/waybills`, cmd.data, {
      headers: { 'Idempotency-Key': cmd.idempotencyKey },
    });

    return res.data;
  },

  addManyToBatch: async (
    batchId: string,
    cmd: IdempotentCommand<{ shipmentIds: string[] }>
  ): Promise<BulkShipmentResult> => {
    const res = await client.post(
      `${BASE}/batches/${encodeURIComponent(batchId)}/shipments`,
      cmd.data,
      { headers: { 'Idempotency-Key': cmd.idempotencyKey } }
    );

    return res.data;
  },

  splitManyUnreserved: async (
    cmd: IdempotentCommand<{ shipmentIds: string[] }>
  ): Promise<BulkShipmentResult> => {
    const res = await client.post(`${BASE}/unreserved-splits`, cmd.data, {
      headers: { 'Idempotency-Key': cmd.idempotencyKey },
    });

    return res.data;
  },
};
