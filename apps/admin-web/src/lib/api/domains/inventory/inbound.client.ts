'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  SimpleInboundDto,
  SimpleInboundResponseDto,
  IndividualInboundDto,
  IndividualInboundResponseDto,
  ReturnInboundDto,
  CancelInboundDto,
  UpdateInboundLineMemoDto,
  VerifyBarcodeRequest,
  VerifyBarcodeResponseDto,
  InboundReceiptsQuery,
  InboundReceiptsResponse,
  InboundWorkLogsQuery,
  InboundWorkLogsResponse,
  InboundStatusQuery,
  InboundActionResponse,
  InboundLineMemoResponse,
  InboundLineStateDto,
  PutawayPendingQuery,
  PutawayPendingResponse,
  WithIdempotencyKey,
} from '../../../types/dto/inventory';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/inbound`;

function buildQueryString(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      params.append(key, String(value));
    }
  });
  return params.toString();
}

export const inboundClient = {
  simple: async (data: WithIdempotencyKey<SimpleInboundDto>): Promise<SimpleInboundResponseDto> => {
    const response = await client.post(`${BASE}/simple`, data);
    return response.data;
  },

  simpleFullscan: async (data: WithIdempotencyKey<SimpleInboundDto>): Promise<SimpleInboundResponseDto> => {
    const response = await client.post(`${BASE}/simple-fullscan`, data);
    return response.data;
  },

  individual: async (data: WithIdempotencyKey<IndividualInboundDto>): Promise<IndividualInboundResponseDto> => {
    const response = await client.post(`${BASE}/individual`, data);
    return response.data;
  },

  verifyBarcode: async (data: VerifyBarcodeRequest): Promise<VerifyBarcodeResponseDto> => {
    const response = await client.post(`${BASE}/verify-barcode`, data);
    return response.data;
  },

  receipts: async (query?: InboundReceiptsQuery, signal?: AbortSignal): Promise<InboundReceiptsResponse> => {
    const qs = buildQueryString((query ?? {}) as Record<string, unknown>);
    const response = await client.get(`${BASE}/receipts${qs ? `?${qs}` : ''}`, { signal });
    return response.data;
  },

  workLogs: async (query?: InboundWorkLogsQuery, signal?: AbortSignal): Promise<InboundWorkLogsResponse> => {
    const qs = buildQueryString((query ?? {}) as Record<string, unknown>);
    const response = await client.get(`${BASE}/work-logs${qs ? `?${qs}` : ''}`, { signal });
    return response.data;
  },

  putawayPending: async ({
    warehouseId,
    cursor,
  }: PutawayPendingQuery): Promise<PutawayPendingResponse> => {
    const qs = buildQueryString({ warehouseId, cursor });
    const response = await client.get(`${BASE}/putaway/pending?${qs}`);
    return response.data;
  },

  status: async (query?: InboundStatusQuery) => {
    const qs = buildQueryString((query ?? {}) as Record<string, unknown>);
    const response = await client.get(`${BASE}/status${qs ? `?${qs}` : ''}`);
    return response.data;
  },

  return: async (data: WithIdempotencyKey<ReturnInboundDto>): Promise<InboundActionResponse> => {
    const response = await client.post(`${BASE}/return`, data);
    return response.data;
  },

  cancel: async (data: WithIdempotencyKey<CancelInboundDto>): Promise<InboundActionResponse> => {
    const response = await client.post(`${BASE}/cancel`, data);
    return response.data;
  },

  lines: {
    state: async (
      lineId: string,
      warehouseId: string
    ): Promise<InboundLineStateDto> => {
      const response = await client.get(
        `${BASE}/lines/${encodeURIComponent(lineId)}/state?${buildQueryString({ warehouseId })}`
      );
      return response.data;
    },

    memo: async (
      lineId: string,
      data: UpdateInboundLineMemoDto
    ): Promise<InboundLineMemoResponse> => {
      const response = await client.post(
        `${BASE}/lines/${encodeURIComponent(lineId)}/memo`,
        data
      );
      return response.data;
    },
  },
};
