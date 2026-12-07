'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  LabelImage,
  LabelSkipReason,
  PngLabelBatch,
  SkuLabelSize,
} from '@packages/domain-types/inventory-label';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/inventory/labels`;

export type { LabelImage, LabelSkipReason, SkuLabelSize };

/** POST /inventory/labels/* 를 format: 'png' 로 부른 응답. 그릴 게 없으면 images 가 비고 skipped 만 온다. */
export type LabelImageBatch = PngLabelBatch;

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
