import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';
import { bySortOrder } from './option-values';
import { isUnlinked } from './stock-links';

export type NamedSku = { id: string; name: string };

export function normalizeName(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s[\]()/·]/g, '');
}

function tidyName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ');
}

export function isSameName(a: string, b: string): boolean {
  return tidyName(a) === tidyName(b);
}

function numbersOf(name: string): string {
  return (name.match(/\d+/g) ?? []).join(' ');
}

function isSameProduct(a: string, b: string): boolean {
  return normalizeName(a) === normalizeName(b) && numbersOf(a) === numbersOf(b);
}

function toOptionKey(texts: string[]): string {
  return texts
    .flatMap((text) => text.split(/[[\]/,·|]/))
    .map(normalizeName)
    .filter(Boolean)
    .sort()
    .join('|');
}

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

  return brackets.some(
    (index) =>
      isSameProduct(name.slice(0, index), productName) &&
      toOptionKey([name.slice(index)]) === optionKey
  );
}

export function findSkuCandidates(
  input: { productName: string; optionNames: string[] },
  skus: NamedSku[]
): string[] {
  if (!normalizeName(input.productName)) {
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
  const optionNames = readOptionNames(row, groups);
  const name = productName.trim();

  return optionNames.length > 0 ? `${name} [${optionNames.join(' / ')}]` : name;
}

export type RowMatch = {
  single: ReadonlyMap<string, NamedSku>;
  unclear: EditorRow[];
  none: EditorRow[];
};

export function matchRows(
  {
    productName,
    groups,
    rows,
  }: {
    productName: string;
    groups: ProductOptionGroupFormRow[];
    rows: EditorRow[];
  },
  skus: NamedSku[]
): RowMatch {
  const skuById = new Map(skus.map(({ id, name }) => [id, { id, name }]));
  const candidatesByKey = new Map(
    rows.map((row) => [
      row.key,
      findSkuCandidates(
        { productName, optionNames: readOptionNames(row, groups) },
        skus
      ),
    ])
  );
  const claims = new Map<string, number>();

  for (const id of [...candidatesByKey.values()].flat()) {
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
    if (!row.active || !isUnlinked(row)) {
      continue;
    }

    const [first, ...others] = candidatesByKey.get(row.key) ?? [];
    const sku = first && skuById.get(first);

    if (!sku) {
      none.push(row);
    } else if (
      others.length === 0 &&
      claims.get(sku.id) === 1 &&
      !usedIds.has(sku.id)
    ) {
      single.set(row.key, sku);
    } else {
      unclear.push(row);
    }
  }

  return { single, unclear, none };
}
