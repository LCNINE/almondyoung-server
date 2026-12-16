import type { ApiClient } from '../../core/data/httpClient';
import type { LocationSearchResult } from './useLocationSearch';

const PAGE = 100;

export async function findShelfByCode(
  api: ApiClient,
  warehouseId: string,
  code: string,
  excludeId?: string | null,
  options: { includeSystem?: boolean } = {}
): Promise<{ id: string; code: string } | null> {
  for (let page = 1; ; page += 1) {
    const qs = new URLSearchParams({
      search: code,
      limit: String(PAGE),
      page: String(page),
      isActive: 'true',
      ...(options.includeSystem ? {} : { isSystem: 'false' }),
    });
    const result = await api.request<LocationSearchResult>({
      path: `/locations/warehouses/${warehouseId}?${qs.toString()}`,
    });
    const found = result.items.find(
      (item) => item.code === code && item.id !== excludeId
    );
    if (found) return { id: found.id, code: found.code };

    if (result.items.length === 0 || page * PAGE >= result.total) return null;
  }
}
