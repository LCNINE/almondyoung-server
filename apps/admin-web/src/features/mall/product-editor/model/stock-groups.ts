import { toNameKey, type NamedSku } from './match-sku';
import { splitStockName } from './start-seed';

export type StockGroup<T> = { product: string | null; skus: T[] };

export function isOptionOf(product: string, sku: NamedSku): boolean {
  const parts = splitStockName(sku.name);

  return parts !== null && toNameKey(parts.product) === toNameKey(product);
}

export function groupStock<T extends NamedSku>(skus: T[]): StockGroup<T>[] {
  const groups = new Map<string, StockGroup<T>>();

  for (const sku of skus) {
    const product = splitStockName(sku.name)?.product ?? null;
    const key = product ? `name:${toNameKey(product)}` : `id:${sku.id}`;
    const group = groups.get(key);

    if (group) {
      group.skus.push(sku);
    } else {
      groups.set(key, { product, skus: [sku] });
    }
  }

  return [...groups.values()].map((group) =>
    group.skus.length > 1 ? group : { ...group, product: null }
  );
}
