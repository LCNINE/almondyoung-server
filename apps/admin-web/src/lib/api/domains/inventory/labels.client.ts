'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type { LabelSkipReason } from '@packages/domain-types/inventory-label';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/inventory/labels`;

/** SKU 라벨 크기. 30×10 mm = 1×3, 50×30 mm = 3×5(물류앱과 같다). */
export type SkuLabelSize = '30x10' | '50x30';

export type { LabelSkipReason };

/** 브라우저 인쇄용 라벨 한 종류. png 는 1비트 PNG base64 이고 픽셀 하나가 라벨 프린터 dot 하나다. */
export interface LabelImage {
  widthMm: number;
  heightMm: number;
  copies: number;
  png: string;
}

/** POST /inventory/labels/* 를 format: 'png' 로 부른 응답(#1539). 그릴 게 없으면 images 가 비고 skipped 만 온다. */
export interface LabelImageBatch {
  format: 'png';
  images: LabelImage[];
  labels: number;
  skipped: { ref: string; code: string | null; reason: LabelSkipReason }[];
}

export interface SkuLabelsRequest {
  size: SkuLabelSize;
  items: { skuId: string; copies: number }[];
}

export type LocationLabelsRequest = { rackId: string } | { locationIds: string[] };

export const labelsClient = {
  skuLabelImages: async (body: SkuLabelsRequest): Promise<LabelImageBatch> => {
    const response = await client.post(`${BASE}/skus`, { ...body, format: 'png' });
    return { ...response.data, images: response.data.images ?? [] };
  },

  locationLabelImages: async (body: LocationLabelsRequest): Promise<LabelImageBatch> => {
    const response = await client.post(`${BASE}/locations`, { ...body, format: 'png' });
    return { ...response.data, images: response.data.images ?? [] };
  },
};
