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
  const saleMode =
    row.saleMode === readSaleMode(before) ? readSaleMode(after) : row.saleMode;
  const isSameKind =
    (row.saleMode === 'comingSoon') === (saleMode === 'comingSoon');
  const isDateMine = isSameKind && row.date !== dateFor(before, row.saleMode);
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

export type HeldPolicy = {
  patch: Partial<StockPolicyDto>;
  current: Pick<EditorRow, 'saleMode' | 'date' | 'discontinuing'>;
  refused: Pick<EditorRow, 'saleMode' | 'date'> | null;
};

function pick<T>(base: T, mine: T, now: T): T {
  return now === base ? mine : now;
}

function releaseOf(policy: StockPolicyDto): string | null {
  return readSaleMode(policy) === 'comingSoon' ? readSaleDate(policy) : null;
}

export function mergeHeldPolicy(
  row: EditorRow,
  base: StockPolicyDto,
  now: StockPolicyDto
): HeldPolicy {
  const isRelease = row.saleMode === 'comingSoon';
  const dateOf = (policy: StockPolicyDto) =>
    isRelease ? releaseOf(policy) : (policy.restockDate ?? null);
  const saleMode = pick(readSaleMode(base), row.saleMode, readSaleMode(now));
  const mine = pick(dateOf(base), row.date, dateOf(now));
  const restockDate = isRelease ? (now.restockDate ?? null) : mine;
  const release = isRelease ? mine : releaseOf(now);
  const comingSoonDate = saleMode === 'comingSoon' ? release : null;
  const discontinuing = pick(
    base.discontinuing ?? false,
    row.discontinuing,
    now.discontinuing ?? false
  );
  const isModeNew = saleMode !== readSaleMode(now);
  const isRefused =
    (row.saleMode !== readSaleMode(base) && row.saleMode !== saleMode) ||
    (row.date !== dateOf(base) &&
      row.date !== (isRelease ? comingSoonDate : restockDate));

  return {
    patch: {
      ...(isModeNew && toSellableFlags(saleMode, now)),
      ...((isModeNew || comingSoonDate !== releaseOf(now)) && {
        availabilityOverride: toAvailabilityOverride(saleMode),
        comingSoonDate,
      }),
      ...(restockDate !== (now.restockDate ?? null) && {
        restockDate,
        restockApproximate: false,
      }),
      ...(discontinuing !== (now.discontinuing ?? false) && { discontinuing }),
    },
    current: {
      saleMode,
      date: saleMode === 'comingSoon' ? comingSoonDate : restockDate,
      discontinuing,
    },
    refused: isRefused ? { saleMode: row.saleMode, date: row.date } : null,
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
