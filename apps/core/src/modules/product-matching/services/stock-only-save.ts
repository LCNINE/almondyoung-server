import type { StockPolicyDto } from '../dto/resolve-matching.dto';
import type { MatchingPolicyDto, UpsertMatchingDto } from '../dto/upsert-matching.dto';

type SaleFlags = { preStockSellable: boolean; alwaysSellableZeroStock: boolean };
type PolicyInput = MatchingPolicyDto | StockPolicyDto;

const SALE_MARKS = [
  'availabilityOverride',
  'comingSoonDate',
  'restockDate',
  'restockApproximate',
  'discontinuing',
] as const;

export const DEFAULT_SALE_FLAGS: SaleFlags = { preStockSellable: true, alwaysSellableZeroStock: false };

export function isFixedSaleFlagPair(policy: PolicyInput | undefined): boolean {
  if (!policy) {
    return false;
  }

  return (
    policy.preStockSellable === true &&
    policy.alwaysSellableZeroStock === false &&
    SALE_MARKS.every((mark) => policy[mark] === undefined)
  );
}

export function isStockOnlyUpsert(dto: UpsertMatchingDto): boolean {
  return dto.masterId === undefined && isFixedSaleFlagPair(dto.policy);
}

export function withoutSaleFlags<T extends PolicyInput>(policy: T): T {
  return { ...policy, preStockSellable: undefined, alwaysSellableZeroStock: undefined };
}

export function keepSaleFlags(
  chosen: Partial<SaleFlags> | undefined,
  ...stored: Array<Partial<SaleFlags> | null | undefined>
): SaleFlags {
  const sources = [chosen, ...stored, DEFAULT_SALE_FLAGS];
  const pick = (key: keyof SaleFlags): boolean =>
    sources.find((source) => typeof source?.[key] === 'boolean')?.[key] ?? DEFAULT_SALE_FLAGS[key];

  return {
    preStockSellable: pick('preStockSellable'),
    alwaysSellableZeroStock: pick('alwaysSellableZeroStock'),
  };
}
