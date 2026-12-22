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
  return dateFor(policy, readSaleMode(policy));
}

function dateFor(policy: StockPolicyDto, saleMode: SaleMode): string | null {
  const date =
    saleMode === 'comingSoon' ? policy.comingSoonDate : policy.restockDate;

  return date ?? null;
}

export function mergePolicy(
  row: EditorRow,
  before: StockPolicyDto,
  after: StockPolicyDto
): Pick<EditorRow, 'saleMode' | 'date' | 'discontinuing'> {
  const nextMode = readSaleMode(after);
  const isDateMine = row.date !== dateFor(before, row.saleMode);
  const isOtherKind =
    (row.saleMode === 'comingSoon') !== (nextMode === 'comingSoon');
  const isModeMine =
    row.saleMode !== readSaleMode(before) || (isDateMine && isOtherKind);
  const saleMode = isModeMine ? row.saleMode : nextMode;
  const isDiscontinuingMine =
    row.discontinuing !== (before.discontinuing ?? false);

  return {
    saleMode,
    date: isDateMine ? row.date : dateFor(after, saleMode),
    discontinuing: isDiscontinuingMine
      ? row.discontinuing
      : (after.discontinuing ?? false),
  };
}

export function changeSaleMode(
  row: EditorRow,
  saleMode: SaleMode,
  original: StockPolicyDto | undefined
): EditorRow {
  if (row.saleMode === saleMode) {
    return row;
  }

  const wasComingSoon = row.saleMode === 'comingSoon';
  const isComingSoon = saleMode === 'comingSoon';

  if (wasComingSoon === isComingSoon) {
    return { ...row, saleMode };
  }

  const date = isComingSoon ? original?.comingSoonDate : original?.restockDate;

  return { ...row, saleMode, date: date ?? null };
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

function toDates(
  row: EditorRow,
  original: StockPolicyDto
): Pick<
  StockPolicyDto,
  'comingSoonDate' | 'restockDate' | 'restockApproximate'
> {
  const originalRestockDate = original.restockDate ?? null;
  const originalApproximate = original.restockApproximate ?? false;

  if (row.saleMode === 'comingSoon') {
    return {
      comingSoonDate: row.date,
      restockDate: originalRestockDate,
      restockApproximate: originalApproximate,
    };
  }

  return {
    comingSoonDate: null,
    restockDate: row.date,
    restockApproximate: row.date === originalRestockDate && originalApproximate,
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

export function toMatchingPolicy(
  row: EditorRow,
  original: StockPolicyDto
): Partial<StockPolicyDto> {
  return {
    ...toSellableFlags(row.saleMode, original),
    ...toDates(row, original),
    availabilityOverride: toAvailabilityOverride(row.saleMode),
    discontinuing: row.discontinuing,
  };
}
