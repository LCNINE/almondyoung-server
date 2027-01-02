import type {
  SkuLabelSize,
  ZplLabelBatch,
} from '@packages/domain-types/inventory-label';
import type { ApiClient } from '../../core/data/httpClient';

export type { SkuLabelSize };

/** POST /inventory/labels/* 응답(format 생략 = zpl). 그릴 게 없으면 data 가 '' 이고 skipped 만 온다. */
export type LabelBatch = ZplLabelBatch;

/** POST /inventory/labels/skus */
export function fetchSkuLabels(
  api: ApiClient,
  body: { size: SkuLabelSize; items: { skuId: string; copies: number }[] }
): Promise<LabelBatch> {
  return api.request<LabelBatch>({
    method: 'POST',
    path: '/inventory/labels/skus',
    body,
  });
}

/** POST /inventory/labels/locations */
export function fetchLocationLabels(
  api: ApiClient,
  body: { rackId: string } | { locationIds: string[] }
): Promise<LabelBatch> {
  return api.request<LabelBatch>({
    method: 'POST',
    path: '/inventory/labels/locations',
    body,
  });
}
