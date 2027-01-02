import type { ApiClient } from '../../core/data/httpClient';
import type { SkuSearchItem } from '../../domains/inventory/types';
import { findShelfByCode } from '../../domains/warehouse/findShelf';

export type FindCode =
  | { kind: 'shelf'; id: string; code: string }
  | { kind: 'sku'; item: SkuSearchItem }
  | { kind: 'none' }
  | { kind: 'failed'; step: 'shelf' | 'sku' };

export async function resolveFindCode(
  api: ApiClient,
  warehouseId: string,
  code: string
): Promise<FindCode> {
  let shelf: { id: string; code: string } | null;
  try {
    shelf = await findShelfByCode(api, warehouseId, code, null, {
      includeSystem: true,
    });
  } catch {
    return { kind: 'failed', step: 'shelf' };
  }

  if (shelf) return { kind: 'shelf', ...shelf };

  try {
    const [item] = await api.request<SkuSearchItem[]>({
      path: `/inventory/skus?barcode=${encodeURIComponent(code)}`,
    });

    return item ? { kind: 'sku', item } : { kind: 'none' };
  } catch {
    return { kind: 'failed', step: 'sku' };
  }
}
