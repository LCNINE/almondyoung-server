'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import { normalizePurchaseOrderList } from './purchase-order-list-envelope';
import type {
  PurchaseOrderDto,
  PurchaseOrderListResponseDto,
  PurchaseOrderListFilters,
  CreatePurchaseOrderRequest,
  UpdatePurchaseOrderLinesRequest,
  OrderPurchaseOrderLineRequest,
  MarkLineUnavailableRequest,
  CancelPurchaseOrderRequest,
  AddToCartRequest,
  UpdateCartItemRequest,
  CreatePurchaseOrderFromCartRequest,
  CartItemDto,
  WithIdempotencyKey,
  ReceivePurchaseOrderRequest,
  PurchaseOrderReceiptResponseDto,
  CancelPurchaseOrderReceiptLineRequest,
  PurchaseOrderReceiptCancelResponseDto,
  ShortClosePurchaseOrderLineRequest,
  UpdatePurchaseOrderLineExpectedArrivalRequest,
  PurchaseOrderInspectionDto,
} from '../../../types/dto/inventory';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/purchase-orders`;

function buildQueryString(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      params.append(key, String(value));
    }
  });
  return params.toString();
}

export const purchaseOrdersClient = {
  list: async (filters?: PurchaseOrderListFilters): Promise<PurchaseOrderListResponseDto> => {
    const response = await client.get(
      `${BASE}?${buildQueryString((filters ?? {}) as Record<string, unknown>)}`
    );
    // core 는 bare array 를 준다 — 감싸지 않으면 목록이 항상 비어 보인다.
    // 근거와 페이지네이션 한계는 normalizePurchaseOrderList 주석 참고.
    return normalizePurchaseOrderList(response.data);
  },

  get: async (id: string): Promise<PurchaseOrderDto> => {
    const response = await client.get(`${BASE}/${encodeURIComponent(id)}`);
    return response.data;
  },

  create: async (data: CreatePurchaseOrderRequest): Promise<PurchaseOrderDto> => {
    const response = await client.post(BASE, data);
    return response.data;
  },

  createFromCart: async (
    data: CreatePurchaseOrderFromCartRequest
  ): Promise<PurchaseOrderDto> => {
    const response = await client.post(`${BASE}/from-cart`, data);
    return response.data;
  },

  updateLines: async (
    id: string,
    data: UpdatePurchaseOrderLinesRequest
  ): Promise<PurchaseOrderDto> => {
    const response = await client.put(`${BASE}/${encodeURIComponent(id)}/lines`, data);
    return response.data;
  },

  orderLine: async (
    poId: string,
    skuId: string,
    data: OrderPurchaseOrderLineRequest
  ): Promise<PurchaseOrderDto> => {
    const response = await client.post(
      `${BASE}/${encodeURIComponent(poId)}/lines/${encodeURIComponent(skuId)}/order`,
      data
    );
    return response.data;
  },

  markLineUnavailable: async (
    poId: string,
    skuId: string,
    data: MarkLineUnavailableRequest
  ): Promise<PurchaseOrderDto> => {
    const response = await client.post(
      `${BASE}/${encodeURIComponent(poId)}/lines/${encodeURIComponent(skuId)}/unavailable`,
      data
    );
    return response.data;
  },

  cancel: async (id: string, data: CancelPurchaseOrderRequest): Promise<PurchaseOrderDto> => {
    const response = await client.post(`${BASE}/${encodeURIComponent(id)}/cancel`, data);
    return response.data;
  },

  receive: async (
    poId: string,
    data: WithIdempotencyKey<ReceivePurchaseOrderRequest>
  ): Promise<PurchaseOrderReceiptResponseDto> => {
    const response = await client.post(`${BASE}/${encodeURIComponent(poId)}/receipts`, data, {
      headers: { 'Idempotency-Key': data.idempotencyKey },
    });
    return response.data;
  },

  cancelReceiptLine: async (
    data: WithIdempotencyKey<CancelPurchaseOrderReceiptLineRequest>
  ): Promise<PurchaseOrderReceiptCancelResponseDto> => {
    const response = await client.post(
      `${BASE}/receipt-lines/${encodeURIComponent(data.receiptLineId)}/cancel`,
      {
        idempotencyKey: data.idempotencyKey,
        quantity: data.quantity,
        lastEditId: data.lastEditId,
        expectedWarehouseId: data.expectedWarehouseId,
      },
      { headers: { 'Idempotency-Key': data.idempotencyKey } }
    );
    return response.data;
  },

  inspections: async (poId: string): Promise<PurchaseOrderInspectionDto[]> => {
    const response = await client.get(`${BASE}/${encodeURIComponent(poId)}/inspections`);
    return response.data;
  },

  setSupplierNotification: async (
    inspectionId: string,
    notified: boolean
  ): Promise<PurchaseOrderInspectionDto> => {
    const response = await client.patch(
      `${BASE}/inspections/${encodeURIComponent(inspectionId)}/supplier-notification`,
      { notified }
    );
    return response.data;
  },

  shortCloseLine: async (poId: string, skuId: string, data: ShortClosePurchaseOrderLineRequest): Promise<PurchaseOrderDto> => {
    const response = await client.post(`${BASE}/${encodeURIComponent(poId)}/lines/${encodeURIComponent(skuId)}/short-close`, data);
    return response.data;
  },

  updateLineExpectedArrival: async (
    poId: string, skuId: string, data: UpdatePurchaseOrderLineExpectedArrivalRequest
  ): Promise<PurchaseOrderDto> => {
    const response = await client.patch(`${BASE}/${encodeURIComponent(poId)}/lines/${encodeURIComponent(skuId)}/expected-arrival`, data);
    return response.data;
  },

  cart: {
    list: async (type?: string): Promise<CartItemDto[]> => {
      const qs = type ? `?type=${type}` : '';
      const response = await client.get(`${BASE}/cart${qs}`);
      return response.data;
    },

    add: async (data: AddToCartRequest): Promise<CartItemDto> => {
      const response = await client.post(`${BASE}/cart`, data);
      return response.data;
    },

    update: async (itemId: string, data: UpdateCartItemRequest): Promise<CartItemDto> => {
      const response = await client.put(`${BASE}/cart/${encodeURIComponent(itemId)}`, data);
      return response.data;
    },

    remove: async (itemId: string): Promise<void> => {
      await client.delete(`${BASE}/cart/${encodeURIComponent(itemId)}`);
    },

    clear: async (type?: string): Promise<void> => {
      const qs = type ? `?type=${type}` : '';
      await client.delete(`${BASE}/cart${qs}`);
    },
  },
};
