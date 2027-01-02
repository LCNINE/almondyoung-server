import { stockErrorText } from './api';
import type { StockGroup, StockSku } from './types';

export interface BatchNote {
  name: string;
  reason: string;
}

export interface BatchResult {
  done: number;
  failed: BatchNote[];
  skipped: BatchNote[];
}

export type Outcome = 'done' | { skip: string };

export async function runEach<T>(
  items: T[],
  nameOf: (t: T) => string,
  run: (t: T) => Promise<Outcome>
): Promise<BatchResult> {
  const result: BatchResult = { done: 0, failed: [], skipped: [] };

  for (const item of items) {
    try {
      const outcome = await run(item);

      if (outcome === 'done') {
        result.done += 1;
      } else {
        result.skipped.push({ name: nameOf(item), reason: outcome.skip });
      }
    } catch (err) {
      result.failed.push({ name: nameOf(item), reason: stockErrorText(err) });
    }
  }

  return result;
}

export function pickedTargets(
  groups: StockGroup[],
  picked: Set<string>
): Array<{ group: StockGroup; sku: StockSku }> {
  return groups.flatMap((group) =>
    group.skus
      .filter((sku) => picked.has(sku.skuId))
      .map((sku) => ({ group, sku }))
  );
}

export function targetName({
  group,
  sku,
}: {
  group: Pick<StockGroup, 'groupName'>;
  sku: Pick<StockSku, 'skuName'>;
}): string {
  if (group.groupName === sku.skuName) {
    return sku.skuName;
  }

  return `${group.groupName} · ${sku.skuName}`;
}

export function pickedGroups(
  groups: StockGroup[],
  picked: Set<string>
): StockGroup[] {
  return groups.filter((group) =>
    group.skus.some((sku) => picked.has(sku.skuId))
  );
}
