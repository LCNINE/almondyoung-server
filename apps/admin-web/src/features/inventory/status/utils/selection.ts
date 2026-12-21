import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';

export type StockTarget = {
  group: StockSummaryGroupDto;
  sku: StockSummaryGroupSkuDto;
};

export function pickedTargets(
  groups: StockSummaryGroupDto[],
  picked: ReadonlySet<string>
): StockTarget[] {
  return groups.flatMap((group) =>
    group.skus
      .filter((sku) => picked.has(sku.skuId))
      .map((sku) => ({ group, sku }))
  );
}

export function pickedGroups(
  groups: StockSummaryGroupDto[],
  picked: ReadonlySet<string>
): StockSummaryGroupDto[] {
  return groups.filter((group) =>
    group.skus.some((sku) => picked.has(sku.skuId))
  );
}

export function targetName({
  group,
  sku,
}: {
  group: Pick<StockSummaryGroupDto, 'groupName'>;
  sku: Pick<StockSummaryGroupSkuDto, 'skuName'>;
}): string {
  if (group.groupName === sku.skuName) return sku.skuName;

  return `${group.groupName} · ${sku.skuName}`;
}
