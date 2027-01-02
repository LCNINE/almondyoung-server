'use client';

// src/lib/api/domains/inventory/stocks.client.ts
// 재고 관련 API 클라이언트

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  StockDto,
  StockSummariesResponseDto,
  SkuTotalStockDto,
  SkuWarehouseStockDto,
  AdjustStockDto,
  AdjustStockResponseDto,
  StockHistoryDto,
  StockQuery,
  StockSummaryQuery,
  StockHistoryQuery,
  StockEventsQuery,
  StockEventsResponseDto,
  StockEventDetailDto,
  StockEventEditsQuery,
  StockEventEditsResponseDto,
  UpdateStockEventRequest,
  CancelStockEventRequest,
  StockSummaryByGroupQuery,
  StockSummaryByGroupResponseDto,
  StockSummarySuppliersResponseDto,
  UnshippedOrdersResponseDto,
} from '../../../types/dto/inventory';

function buildQueryString(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      params.append(key, String(value));
    }
  });
  return params.toString();
}

export const stocksClient = {
  getStocks: async (query: StockQuery = {}): Promise<StockDto[]> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks?${buildQueryString(query as Record<string, unknown>)}`
    );
    return response.data;
  },

  getStockSummary: async (
    query: StockSummaryQuery = {}
  ): Promise<StockSummariesResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/summary?${buildQueryString(query as Record<string, unknown>)}`
    );
    return response.data;
  },

  getStockSummaryByGroup: async (
    query: StockSummaryByGroupQuery = {}
  ): Promise<StockSummaryByGroupResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/summary/by-group?${buildQueryString(query as Record<string, unknown>)}`
    );
    return response.data;
  },

  getStockSummarySuppliers:
    async (): Promise<StockSummarySuppliersResponseDto> => {
      const response = await client.get(
        `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/summary/suppliers`
      );

      return response.data;
    },

  getUnshippedOrders: async (
    skuId: string,
    warehouseId: string
  ): Promise<UnshippedOrdersResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/sku/${encodeURIComponent(skuId)}/warehouse/${encodeURIComponent(warehouseId)}/unshipped-orders`
    );
    return response.data;
  },

  getSkuTotalStock: async (skuId: string): Promise<SkuTotalStockDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/sku/${encodeURIComponent(skuId)}/total`
    );
    return response.data;
  },

  getSkuWarehouseStock: async (
    skuId: string,
    warehouseId: string
  ): Promise<SkuWarehouseStockDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/sku/${encodeURIComponent(
        skuId
      )}/warehouse/${encodeURIComponent(warehouseId)}`
    );
    return response.data;
  },

  adjustStock: async (
    data: AdjustStockDto
  ): Promise<AdjustStockResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/adjust`,
      data
    );

    return response.data;
  },

  getStockHistory: async (
    query: StockHistoryQuery
  ): Promise<StockHistoryDto[]> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/history?${buildQueryString(query as unknown as Record<string, unknown>)}`
    );
    return response.data;
  },

  getStockEvents: async (
    query: StockEventsQuery
  ): Promise<StockEventsResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/events?${buildQueryString({ ...query })}`
    );

    return response.data;
  },

  getStockEvent: async (eventId: string): Promise<StockEventDetailDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/events/${encodeURIComponent(eventId)}`
    );

    return response.data;
  },

  updateStockEvent: async ({
    eventId,
    ...data
  }: UpdateStockEventRequest & {
    idempotencyKey: string;
  }): Promise<StockEventDetailDto> => {
    const response = await client.patch(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/events/${encodeURIComponent(eventId)}`,
      data
    );

    return response.data;
  },

  getStockEventEdits: async (
    query: StockEventEditsQuery
  ): Promise<StockEventEditsResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/event-edits?${buildQueryString({ ...query })}`
    );

    return response.data;
  },

  cancelStockEvent: async ({
    eventId,
    lastEditId,
  }: CancelStockEventRequest): Promise<void> => {
    await client.delete(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/stocks/events/${encodeURIComponent(eventId)}/cancel`,
      { data: { lastEditId } }
    );
  },
};
