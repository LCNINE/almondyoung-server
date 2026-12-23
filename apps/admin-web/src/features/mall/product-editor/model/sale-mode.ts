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

export type PolicyField = 'sale' | 'restock' | 'discontinuing';

export type FullPolicy = Required<StockPolicyDto>;

export type HeldDecision<Field extends string> = {
  policy: FullPolicy;
  fields: ReadonlySet<Field>;
};

export type HeldPolicy = {
  patch: Partial<StockPolicyDto>;
  seen: Partial<StockPolicyDto>;
  merged: FullPolicy;
  mine: FullPolicy;
  current: FullPolicy;
  refused: PolicyField[];
};

type ReadPolicy = (policy: FullPolicy) => Partial<StockPolicyDto>;

const POLICY_UNITS: Record<PolicyField, ReadPolicy> = {
  sale: ({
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
  restock: ({ restockDate, restockApproximate }) => ({
    restockDate,
    restockApproximate,
  }),
  discontinuing: ({ discontinuing }) => ({ discontinuing }),
};

const POLICY_FIELDS: PolicyField[] = ['sale', 'restock', 'discontinuing'];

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

export function readSale(
  policy: StockPolicyDto
): Pick<EditorRow, 'saleMode' | 'date' | 'discontinuing'> {
  return {
    saleMode: readSaleMode(policy),
    date: readSaleDate(policy),
    discontinuing: policy.discontinuing ?? false,
  };
}

export function readRowPolicy(
  row: EditorRow,
  kept: StockPolicyDto
): FullPolicy {
  return normalize({ ...kept, ...toMatchingPolicy(row, kept) });
}

export function hasPolicyChange(
  old: StockPolicyDto,
  policy: StockPolicyDto,
  field?: PolicyField
): boolean {
  const fields = field ? [field] : POLICY_FIELDS;

  return fields.some((name) => {
    const [before, after] = [old, policy].map((value) =>
      JSON.stringify(POLICY_UNITS[name](normalize(value)))
    );

    return before !== after;
  });
}

export function takePolicyFields(
  policy: FullPolicy,
  from: FullPolicy,
  fields: PolicyField[]
): FullPolicy {
  return fields.reduce(
    (taken, field) => ({ ...taken, ...POLICY_UNITS[field](from) }),
    policy
  );
}

export function mergeHeldPolicy(
  row: EditorRow,
  base: StockPolicyDto,
  now: StockPolicyDto,
  decision?: HeldDecision<string>
): HeldPolicy {
  const was = normalize(base);
  const current = normalize(now);
  const edited = readRowPolicy(row, decision?.policy ?? base);
  const refused: PolicyField[] = [];
  let mine = current;
  let patch: Partial<StockPolicyDto> = {};
  let seen: Partial<StockPolicyDto> = {};

  for (const field of POLICY_FIELDS) {
    const isDecided = decision?.fields.has(field) ?? false;
    const isEdited = isDecided || hasPolicyChange(was, edited, field);
    const isPending = isEdited && hasPolicyChange(current, edited, field);
    const isRefused = isPending && hasPolicyChange(was, current, field);

    if (isEdited) {
      mine = takePolicyFields(mine, edited, [field]);
    }

    if (isRefused) {
      refused.push(field);
    } else if (isPending) {
      patch = { ...patch, ...POLICY_UNITS[field](edited) };
    }

    if (isDecided || (isPending && !isRefused)) {
      seen = { ...seen, ...POLICY_UNITS[field](current) };
    }
  }

  return {
    patch,
    seen,
    merged: { ...current, ...patch },
    mine,
    current,
    refused,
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
