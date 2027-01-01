import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';
import {
  toShipmentPhase,
  type ShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';

export type RelatedOrder = {
  salesOrderId: string;
  displayOrderNo: string | null;
  channelOrderId: string;
  salesChannel: string;
  orderedAt: string;
  totalAmount: number | null;
  phase: ShipmentPhase;
  sameAddress: boolean;
  matchedBy: 'customer' | 'phone';
};

export type RelatedOrdersPage = {
  items: RelatedOrder[];
  nextCursor: string | null;
  phoneMatchUnavailable: 'masked' | 'unavailable' | null;
};

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseRelatedOrders(value: unknown): RelatedOrdersPage {
  const body = object(value);
  if (!body || !Array.isArray(body.items)) {
    throw new Error('다른 주문 응답을 읽지 못했습니다.');
  }

  const items = body.items.map((raw): RelatedOrder => {
    const row = object(raw);
    const phase = toShipmentPhase(row?.phase);
    if (
      !row ||
      typeof row.salesOrderId !== 'string' ||
      (row.displayOrderNo !== null && typeof row.displayOrderNo !== 'string') ||
      typeof row.channelOrderId !== 'string' ||
      typeof row.salesChannel !== 'string' ||
      typeof row.orderedAt !== 'string' ||
      !Number.isFinite(Date.parse(row.orderedAt)) ||
      (row.totalAmount !== null &&
        (typeof row.totalAmount !== 'number' ||
          !Number.isFinite(row.totalAmount))) ||
      !phase ||
      typeof row.sameAddress !== 'boolean' ||
      (row.matchedBy !== 'customer' && row.matchedBy !== 'phone')
    ) {
      throw new Error('다른 주문 응답을 읽지 못했습니다.');
    }

    return {
      salesOrderId: row.salesOrderId,
      displayOrderNo: row.displayOrderNo,
      channelOrderId: row.channelOrderId,
      salesChannel: row.salesChannel,
      orderedAt: row.orderedAt,
      totalAmount: row.totalAmount,
      phase,
      sameAddress: row.sameAddress,
      matchedBy: row.matchedBy,
    };
  });

  const nextCursor = body.nextCursor;
  const phoneMatchUnavailable = body.phoneMatchUnavailable;
  if (
    (nextCursor !== null && typeof nextCursor !== 'string') ||
    (phoneMatchUnavailable !== null &&
      phoneMatchUnavailable !== 'masked' &&
      phoneMatchUnavailable !== 'unavailable')
  ) {
    throw new Error('다른 주문 응답을 읽지 못했습니다.');
  }

  return {
    items,
    nextCursor,
    phoneMatchUnavailable,
  };
}

export async function readRelatedOrders(
  salesOrderId: string,
  cursor: string | null
): Promise<RelatedOrdersPage> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const response = await client.get<unknown>(
    `${ALMONDYOUNG_API_BASE_URL}/sales-orders/${encodeURIComponent(salesOrderId)}/related${query}`
  );

  return parseRelatedOrders(response.data);
}
