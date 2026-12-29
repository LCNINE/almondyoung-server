'use client';

// src/lib/api/domains/inventory/skus.client.ts
// SKU 관련 API 클라이언트

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  CreateSkuDto,
  UpdateSkuDto,
  SkuResponseDto,
  AddBarcodeDto,
  BarcodeDto,
  SkuStockSummaryDto,
  SkuQuery,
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

export const skusClient = {
  createSku: async (data: CreateSkuDto): Promise<SkuResponseDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus`,
      data
    );
    return response.data;
  },

  getSkus: async (
    query: SkuQuery = {}
  ): Promise<{
    items: SkuResponseDto[];
    total: number;
    limit: number;
    offset: number;
  }> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus?${buildQueryString(query as Record<string, unknown>)}`
    );
    // 백엔드 GET /inventory/skus 는 SkuResponseDto[] 배열을 그대로 반환하므로
    // 선언된 페이지네이션 형태로 정규화한다.
    const data = response.data;
    if (Array.isArray(data)) {
      return {
        items: data,
        total: data.length,
        limit: query.limit ?? data.length,
        offset: query.offset ?? 0,
      };
    }
    return data;
  },

  /**
   * SKU 이름 **또는** 코드로 부분일치 검색한다. getSkus 는 name 만 부분일치이고
   * code 는 정확일치라, 검색창 하나로 둘 다 잡으려면 이 엔드포인트를 써야 한다.
   */
  searchAdvanced: async (query: {
    search?: string;
    /** SKU명 일부 · SKU 코드 · 바코드(기본·보조) 중 하나와 맞으면 찾는다. 서버는 적용한 값을 응답 q 로 돌려준다. */
    q?: string;
    /** 칸별 필터 — name·supplierName 은 부분일치, code·barcode 는 정확일치. */
    name?: string;
    code?: string;
    barcode?: string;
    supplierName?: string;
    groupId?: string;
    /** true 면 상품에 연결되지 않은 SKU 만 찾는다. */
    unlinked?: boolean;
    sortBy?: 'name' | 'code' | 'createdAt' | 'updatedAt';
    sortOrder?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): Promise<{
    items: SkuResponseDto[];
    total: number;
    limit: number;
    offset: number;
    q?: string;
  }> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/search/advanced?${buildQueryString(query)}`
    );
    return response.data;
  },

  getSku: async (id: string): Promise<SkuResponseDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(id)}`
    );
    return response.data;
  },

  updateSku: async (
    id: string,
    data: UpdateSkuDto
  ): Promise<SkuResponseDto> => {
    const response = await client.put(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(id)}`,
      data
    );
    return response.data;
  },

  deleteSku: async (id: string): Promise<void> => {
    await client.delete(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(id)}`
    );
  },

  addBarcode: async (id: string, data: AddBarcodeDto): Promise<BarcodeDto> => {
    const response = await client.post(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(id)}/barcodes`,
      data
    );
    return response.data;
  },

  removeBarcode: async (id: string, barcodeId: string): Promise<void> => {
    await client.delete(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(
        id
      )}/barcodes/${encodeURIComponent(barcodeId)}`
    );
  },

  getSkuStockSummary: async (id: string): Promise<SkuStockSummaryDto> => {
    const response = await client.get(
      `${ALMONDYOUNG_API_BASE_URL}/inventory/skus/${encodeURIComponent(id)}/stock-summary`
    );
    return response.data;
  },
};
