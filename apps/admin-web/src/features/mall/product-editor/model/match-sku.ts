import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';
import { formatSkuName } from './new-sku';
import { bySortOrder } from './option-values';
import { isUnlinked } from './stock-links';

export type NamedSku = { id: string; name: string; code?: string };

export function pickSku({ id, name, code }: NamedSku): NamedSku {
  return code ? { id, name, code } : { id, name };
}

export function normalizeName(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s[\]()/·]/g, '');
}

export function toNameKey(name: string): string {
  return name.normalize('NFC').trim();
}

export function isSameName(a: string, b: string): boolean {
  return toNameKey(a) === toNameKey(b);
}

function isSameProduct(a: string, b: string): boolean {
  return toNameKey(a).toLowerCase() === toNameKey(b).toLowerCase();
}

function toOptionKey(texts: string[]): string {
  return texts
    .flatMap((text) => text.split(/[[\]/,·|]/))
    .map(normalizeName)
    .filter(Boolean)
    .sort()
    .join('|');
}

const BRACKET_GROUPS = /^(?:\s*\[[^[\]]*\])+\s*$/;

function matchesName(
  name: string,
  productName: string,
  optionNames: string[]
): boolean {
  if (optionNames.length === 0) {
    return isSameProduct(name, productName);
  }

  const optionKey = toOptionKey(optionNames);
  const brackets = [...name.matchAll(/\[/g)].map((match) => match.index);

  return brackets.some((index) => {
    const options = name.slice(index);

    return (
      BRACKET_GROUPS.test(options) &&
      isSameProduct(name.slice(0, index), productName) &&
      toOptionKey([options]) === optionKey
    );
  });
}

export function findSkuCandidates(
  input: { productName: string; optionNames: string[] },
  skus: NamedSku[]
): string[] {
  if (!input.productName.trim()) {
    return [];
  }

  return skus
    .filter((sku) =>
      matchesName(sku.name, input.productName, input.optionNames)
    )
    .map((sku) => sku.id);
}

function readOptionNames(
  row: EditorRow,
  groups: ProductOptionGroupFormRow[]
): string[] {
  const valueIds = new Set(row.key.split('.'));

  return [...groups]
    .sort(bySortOrder)
    .flatMap((group) =>
      group.values
        .filter((value) => valueIds.has(value.clientId))
        .map((value) => value.displayName.trim())
    );
}

export function toSkuName(
  productName: string,
  row: EditorRow,
  groups: ProductOptionGroupFormRow[]
): string {
  return formatSkuName(productName, readOptionNames(row, groups));
}

export type RowScope = { keys: ReadonlySet<string>; text: string };

export type RowMatch = {
  single: ReadonlyMap<string, NamedSku>;
  unclear: EditorRow[];
  none: EditorRow[];
};

function claimSkus(
  rows: EditorRow[],
  scope: ReadonlySet<string>,
  candidatesByKey: ReadonlyMap<string, NamedSku[]>
): RowMatch {
  const claims = new Map<string, number>();

  for (const { id } of [...candidatesByKey.values()].flat()) {
    claims.set(id, (claims.get(id) ?? 0) + 1);
  }

  const usedIds = new Set(
    rows.flatMap((row) => [
      ...(row.sku ? [row.sku.id] : []),
      ...(row.bundle ?? []).map((link) => link.skuId),
    ])
  );
  const single = new Map<string, NamedSku>();
  const unclear: EditorRow[] = [];
  const none: EditorRow[] = [];

  for (const row of rows) {
    if (!scope.has(row.key) || !isUnlinked(row)) {
      continue;
    }

    const [sku, ...others] = candidatesByKey.get(row.key) ?? [];

    if (!sku) {
      none.push(row);
    } else if (
      others.length === 0 &&
      claims.get(sku.id) === 1 &&
      !usedIds.has(sku.id)
    ) {
      single.set(row.key, pickSku(sku));
    } else {
      unclear.push(row);
    }
  }

  return { single, unclear, none };
}

export type NamedOptions = {
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

function readCandidates(
  { productName, groups, rows }: NamedOptions,
  skus: NamedSku[]
): Map<string, NamedSku[]> {
  return new Map(
    rows.map((row) => {
      const ids = new Set(
        findSkuCandidates(
          { productName, optionNames: readOptionNames(row, groups) },
          skus
        )
      );

      return [row.key, skus.filter((sku) => ids.has(sku.id))];
    })
  );
}

export function matchTaken(
  options: NamedOptions,
  taken: ReadonlyMap<string, NamedSku[]>
): RowMatch {
  const skus = new Map([...taken.values()].flat().map((sku) => [sku.id, sku]));
  const candidatesByKey = readCandidates(options, [...skus.values()]);

  for (const [key, refused] of taken) {
    const candidates = [...(candidatesByKey.get(key) ?? []), ...refused];

    candidatesByKey.set(key, [
      ...new Map(candidates.map((sku) => [sku.id, sku])).values(),
    ]);
  }

  return claimSkus(options.rows, new Set(taken.keys()), candidatesByKey);
}

export function matchRows(
  {
    scope,
    ...options
  }: NamedOptions & {
    scope?: ReadonlySet<string>;
  },
  skus: NamedSku[]
): RowMatch {
  const activeKeys = new Set(
    options.rows
      .filter((row) => row.active && (!scope || scope.has(row.key)))
      .map((row) => row.key)
  );

  return claimSkus(options.rows, activeKeys, readCandidates(options, skus));
}
