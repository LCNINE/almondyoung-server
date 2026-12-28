import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { EditorRow, SaleMode } from './editor-row';

export function readSaleMode(policy: StockPolicyDto): SaleMode {
  if (policy.availabilityOverride === 'coming_soon') {
    return 'comingSoon';
  }

  if (policy.availabilityOverride === 'manual_out_of_stock') {
    return 'soldOut';
  }

  if (policy.preStockSellable || policy.alwaysSellableZeroStock) {
    return 'backorder';
  }

  return 'stock';
}

export function readSaleDate(policy: StockPolicyDto): string | null {
  const date =
    readSaleMode(policy) === 'comingSoon'
      ? policy.comingSoonDate
      : policy.restockDate;

  return date ?? null;
}

export type FullPolicy = Required<StockPolicyDto>;

export const NEW_POLICY: FullPolicy = {
  preStockSellable: true,
  alwaysSellableZeroStock: false,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};

export function toFullPolicy(policy: StockPolicyDto): FullPolicy {
  const isComingSoon = readSaleMode(policy) === 'comingSoon';

  return {
    preStockSellable: policy.preStockSellable,
    alwaysSellableZeroStock: policy.alwaysSellableZeroStock,
    availabilityOverride: policy.availabilityOverride ?? null,
    comingSoonDate: isComingSoon ? (policy.comingSoonDate ?? null) : null,
    restockDate: policy.restockDate ?? null,
    restockApproximate: policy.restockApproximate ?? false,
    discontinuing: policy.discontinuing ?? false,
  };
}

export function readSale(
  policy: StockPolicyDto
): Pick<EditorRow, 'saleMode' | 'date' | 'discontinuing' | 'policy'> {
  return {
    saleMode: readSaleMode(policy),
    date: readSaleDate(policy),
    discontinuing: policy.discontinuing ?? false,
    policy: {
      ...toFullPolicy(policy),
      comingSoonDate: policy.comingSoonDate ?? null,
    },
  };
}

export function changeSaleMode(row: EditorRow, saleMode: SaleMode): EditorRow {
  if (row.saleMode === saleMode) {
    return row;
  }

  const wasComingSoon = row.saleMode === 'comingSoon';
  const isComingSoon = saleMode === 'comingSoon';

  if (wasComingSoon === isComingSoon) {
    return { ...row, saleMode };
  }

  const kept = row.policy ?? NEW_POLICY;
  const policy = wasComingSoon
    ? { ...kept, comingSoonDate: row.date }
    : { ...kept, ...toRestock(row, kept) };
  const date = isComingSoon ? policy.comingSoonDate : policy.restockDate;

  return { ...row, saleMode, date: date ?? null, policy };
}

function toSellableFlags(
  saleMode: SaleMode,
  original: StockPolicyDto
): Pick<StockPolicyDto, 'preStockSellable' | 'alwaysSellableZeroStock'> {
  const keep =
    saleMode === readSaleMode(original) ||
    saleMode === 'comingSoon' ||
    saleMode === 'soldOut';

  if (keep) {
    return {
      preStockSellable: original.preStockSellable,
      alwaysSellableZeroStock: original.alwaysSellableZeroStock,
    };
  }

  return {
    preStockSellable: saleMode === 'backorder',
    alwaysSellableZeroStock: false,
  };
}

function toRestock(
  { date }: EditorRow,
  kept: StockPolicyDto
): Pick<StockPolicyDto, 'restockDate' | 'restockApproximate'> {
  return {
    restockDate: date,
    restockApproximate:
      date === (kept.restockDate ?? null) && (kept.restockApproximate ?? false),
  };
}

function toAvailabilityOverride(
  saleMode: SaleMode
): StockPolicyDto['availabilityOverride'] {
  if (saleMode === 'comingSoon') {
    return 'coming_soon';
  }

  if (saleMode === 'soldOut') {
    return 'manual_out_of_stock';
  }

  return null;
}

export function toMatchingPolicy(row: EditorRow): FullPolicy {
  const kept = row.policy ?? NEW_POLICY;

  return toFullPolicy({
    ...kept,
    ...toSellableFlags(row.saleMode, kept),
    ...(row.saleMode === 'comingSoon'
      ? { comingSoonDate: row.date }
      : toRestock(row, kept)),
    availabilityOverride: toAvailabilityOverride(row.saleMode),
    discontinuing: row.discontinuing,
  });
}
