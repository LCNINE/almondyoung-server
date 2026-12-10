'use client';

// src/lib/api/domains/orders/picking.client.ts
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  PickingHandoffRequest,
  PickingHandoffResult,
} from '@/lib/types/dto/fulfillment';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/picking`;

export const pickingClient = {
  handoffV2: async (
    data: PickingHandoffRequest,
    idempotencyKey: string
  ): Promise<PickingHandoffResult> => {
    const res = await client.post(`${BASE}/v2/handoffs`, data, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    return res.data;
  },
};
