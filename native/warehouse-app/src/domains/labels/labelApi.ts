import type { LabelSkipReason } from '@packages/domain-types/inventory-label';
import type { ApiClient } from '../../core/data/httpClient';

/** SKU 라벨 크기. 30×10 mm = 1×3, 50×30 mm = 3×5. */
export type SkuLabelSize = '30x10' | '50x30';

/** POST /inventory/labels/* 응답(#1281). 그릴 게 없으면 data 가 '' 이고 skipped 만 온다. */
export interface LabelBatch {
  format: 'zpl';
  data: string;
  labels: number;
  skipped: { ref: string; code: string | null; reason: LabelSkipReason }[];
}

/** POST /inventory/labels/skus */
export function fetchSkuLabels(
  api: ApiClient,
  body: { size: SkuLabelSize; items: { skuId: string; copies: number }[] },
): Promise<LabelBatch> {
  return api.request<LabelBatch>({ method: 'POST', path: '/inventory/labels/skus', body });
}

/** POST /inventory/labels/locations */
export function fetchLocationLabels(
  api: ApiClient,
  body: { rackId: string } | { locationIds: string[] },
): Promise<LabelBatch> {
  return api.request<LabelBatch>({ method: 'POST', path: '/inventory/labels/locations', body });
}
