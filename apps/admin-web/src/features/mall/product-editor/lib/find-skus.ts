import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { parseServerError } from '@/lib/api/server-error';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { skuSearchIgnored } from '../../../inventory/skus/lib/sku-search';

const PAGE_SIZE = 200;

export const SKU_QUERY_LIMIT = 200;

export class SkuSearchUnsupported extends Error {}

export function toSkuQuery(text: string): string {
  return text.normalize('NFC').trim().slice(0, SKU_QUERY_LIMIT).trim();
}

export async function readSkusByName(name: string): Promise<SkuResponseDto[]> {
  const q = toSkuQuery(name);
  const skus = new Map<string, SkuResponseDto>();

  if (!q) {
    return [];
  }

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await skusClient.searchAdvanced({
      q,
      limit: PAGE_SIZE,
      offset,
      sortBy: 'code',
      sortOrder: 'asc',
    });

    if (skuSearchIgnored(q, page)) {
      throw new SkuSearchUnsupported();
    }

    for (const sku of page.items) {
      skus.set(sku.id, sku);
    }

    if (offset + PAGE_SIZE >= page.total) {
      if (skus.size < page.total) {
        throw new Error('sku list changed while reading');
      }

      return [...skus.values()];
    }
  }
}

export function explainSkuError(error: unknown): string {
  if (error instanceof SkuSearchUnsupported) {
    return '서버가 아직 이 검색을 지원하지 않아서 재고를 찾지 못했어요.';
  }

  if (parseServerError(error).denied) {
    return '재고를 볼 권한이 없어서 찾지 못했어요.';
  }

  return '재고를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.';
}
