import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { parseServerError } from '@/lib/api/server-error';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { skuSearchIgnored } from '../../../inventory/skus/lib/sku-search';
import { isSameName } from '../model/match-sku';
import type { TakenName } from '../model/new-sku';

const PAGE_SIZE = 200;

export const SKU_QUERY_LIMIT = 200;

export class SkuSearchUnsupported extends Error {}

export function toSkuQuery(text: string): string {
  return text
    .normalize('NFC')
    .trim()
    .slice(0, SKU_QUERY_LIMIT)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();
}

async function readPages(
  q: string,
  unlinked: boolean
): Promise<SkuResponseDto[] | null> {
  const skus = new Map<string, SkuResponseDto>();
  let total: number | null = null;

  for (let offset = 0; total === null || offset < total; offset += PAGE_SIZE) {
    const page = await skusClient.searchAdvanced({
      q,
      ...(unlinked && { unlinked }),
      limit: PAGE_SIZE,
      offset,
      sortBy: 'code',
      sortOrder: 'asc',
    });

    if (skuSearchIgnored(q, page)) {
      throw new SkuSearchUnsupported();
    }

    if (total !== null && page.total !== total) {
      return null;
    }

    total = page.total;

    for (const sku of page.items) {
      skus.set(sku.id, sku);
    }
  }

  return skus.size === total ? [...skus.values()] : null;
}

export async function readSkusByName(
  name: string,
  unlinked = false
): Promise<SkuResponseDto[]> {
  const q = toSkuQuery(name);

  if (!q) {
    return [];
  }

  const skus = (await readPages(q, unlinked)) ?? (await readPages(q, unlinked));

  if (!skus) {
    throw new Error('sku list changed while reading');
  }

  return skus;
}

function commonStart(names: string[]): string {
  return names.reduce((start, name) => {
    let length = 0;

    while (length < start.length && start[length] === name[length]) {
      length += 1;
    }

    return start.slice(0, length);
  });
}

export async function findTakenNames(names: string[]): Promise<TakenName[]> {
  const skus = await readSkusByName(
    commonStart(names.map((name) => name.normalize('NFC').trim()))
  );

  return names.flatMap((name) => {
    const same = skus.filter((sku) => isSameName(sku.name, name));

    return same.length > 0
      ? [{ name, skus: same.map(({ id, name }) => ({ id, name })) }]
      : [];
  });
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
