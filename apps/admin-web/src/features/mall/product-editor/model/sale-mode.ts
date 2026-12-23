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
  seen: Partial<StockPolicyDto>;
  current: Pick<EditorRow, 'saleMode' | 'date' | 'discontinuing'>;
  refused: Pick<EditorRow, 'saleMode' | 'date'> | null;
};

type FullPolicy = Required<StockPolicyDto>;

const HELD_UNITS: ((policy: FullPolicy) => Partial<StockPolicyDto>)[] = [
  ({
    availabilityOverride,
    comingSoonDate,
    preStockSellable,
    alwaysSellableZeroStock,
  }) => ({
    availabilityOverride,
    comingSoonDate,
    preStockSellable,
    alwaysSellableZeroStock,
  }),
  ({ restockDate, restockApproximate }) => ({
    restockDate,
    restockApproximate,
  }),
  ({ discontinuing }) => ({ discontinuing }),
];

function normalize(policy: StockPolicyDto): FullPolicy {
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

export function mergeHeldPolicy(
  row: EditorRow,
  base: StockPolicyDto,
  now: StockPolicyDto
): HeldPolicy {
  const [was, mine, theirs] = [
    base,
    { ...base, ...toMatchingPolicy(row, base) },
    now,
  ].map(normalize);
  let patch: Partial<StockPolicyDto> = {};
  let seen: Partial<StockPolicyDto> = {};
  let own = theirs;
  let isRefused = false;

  for (const unit of HELD_UNITS) {
    const [old, edited, current] = [was, mine, theirs].map((policy) =>
      JSON.stringify(unit(policy))
    );

    if (edited !== old) {
      own = { ...own, ...unit(mine) };
    }

    if (edited !== old && current === old) {
      patch = { ...patch, ...unit(mine) };
      seen = { ...seen, ...unit(theirs) };
    } else if (edited !== old && edited !== current) {
      isRefused = true;
    }
  }

  const merged = { ...theirs, ...patch };

  return {
    patch,
    seen,
    current: {
      saleMode: readSaleMode(merged),
      date: readSaleDate(merged),
      discontinuing: merged.discontinuing,
    },
    refused: isRefused
      ? { saleMode: readSaleMode(own), date: readSaleDate(own) }
      : null,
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
