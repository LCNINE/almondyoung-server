'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import type { UsualShelfDto } from '../../../types/dto/inventory';
import { client } from '../../client';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/inventory/label-queue`;

export type LabelQueueSort = 'created' | 'name' | 'supplier';

/** 정해진 선반과 들어간 곳은 창고를 주고 읽었을 때만 온다. */
export interface LabelQueueLine extends UsualShelfDto {
  id: string;
  skuId: string;
  skuCode: string;
  barcode: string | null;
  productName: string;
  optionName: string;
  supplierName: string | null;
  received: boolean;
  copies: number;
  deleted: boolean;
  createdAt: string;
  landed?: { code: string | null; pending: boolean } | null;
}

export interface LabelQueueAddItem {
  skuId: string;
  copies: number;
  received: boolean;
}

export interface LabelQueueExpectedLine {
  id: string;
  copies: number;
}

export interface LabelQueueShelf {
  id: string;
  locationId: string;
  rememberAsUsual?: true;
}

export interface LabelQueueReceiveRequest {
  ids: string[];
  warehouseId: string;
  idempotencyKey: string;
  expected?: LabelQueueExpectedLine[];
  shelves?: LabelQueueShelf[];
}

export interface LabelQueueReceiveResult {
  received: number;
  lineIds: string[];
}

export const labelQueueClient = {
  list: async (sort: LabelQueueSort, warehouseId?: string): Promise<LabelQueueLine[]> => {
    const params = new URLSearchParams({ sort, ...(warehouseId && { warehouseId }) });
    const response = await client.get(`${BASE}?${params}`);

    return response.data?.lines ?? [];
  },

  add: async (items: LabelQueueAddItem[]): Promise<{ added: number }> => {
    const response = await client.post(BASE, { items });
    return response.data;
  },

  setCopies: async (id: string, copies: number): Promise<LabelQueueLine> => {
    const response = await client.patch(`${BASE}/${encodeURIComponent(id)}`, { copies });
    return response.data;
  },

  remove: async (body: { ids: string[] } | { all: true }): Promise<{ deleted: number }> => {
    const response = await client.post(`${BASE}/delete`, body);
    return response.data;
  },

  consume: async (items: { id: string; copies: number }[]): Promise<{ consumed: number; removed: number }> => {
    const response = await client.post(`${BASE}/consume`, { items });
    return response.data;
  },

  receive: async (body: LabelQueueReceiveRequest): Promise<LabelQueueReceiveResult> => {
    const response = await client.post(
      `${BASE}/receive`,
      { ...body, contractVersion: 2 },
      { headers: { 'Idempotency-Key': body.idempotencyKey } },
    );
    return response.data;
  },
};
