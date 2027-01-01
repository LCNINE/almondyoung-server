import type { PricingRulesResponseDto } from '@/lib/types/dto/products';
import type { EditorDraft } from './editor-draft';
import { isUnnamed, type EditorRow } from './editor-row';
import { toNameKey, type NamedSku } from './match-sku';
import { addGroup, addValues, renameGroup } from './option-edits';
import { readTablePrices } from './price-rules';
import { NEW_POLICY, toMatchingPolicy } from './sale-mode';
import { withSku } from './stock-links';

const GROUP_NAME = '옵션';
const NAME_WITH_OPTION = /^(.*\S)\s*\[([^[\]]*)\]\s*$/;

export type EditorSeed = { name: string; skus: NamedSku[]; values: string[] };

export type StockSeed =
  | { seed: EditorSeed; repeated: [] }
  | { seed: null; repeated: string[] };

function findRepeated(names: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();

  for (const name of names) {
    const key = toNameKey(name);

    if (seen.has(key)) {
      repeated.add(key);
    }

    seen.add(key);
  }

  return [...repeated];
}

export function splitStockName(
  name: string
): { product: string; option: string } | null {
  const [, product = '', option = ''] = name.match(NAME_WITH_OPTION) ?? [];

  return product.trim() && option.trim()
    ? { product: product.trim(), option: option.trim() }
    : null;
}

function readOptions(
  names: string[]
): { product: string; values: string[] } | null {
  const parts = names.map(
    (name) => splitStockName(name) ?? { product: '', option: '' }
  );
  const [{ product }] = parts;
  const values = parts.map(({ option }) => option);
  const isShared =
    product !== '' &&
    parts.every((part) => toNameKey(part.product) === toNameKey(product));

  return isShared && values.every(Boolean) && findRepeated(values).length === 0
    ? { product, values }
    : null;
}

export function readStockSeed(skus: NamedSku[]): StockSeed {
  const names = skus.map((sku) => sku.name.trim());
  const repeated = findRepeated(names);

  if (repeated.length > 0) {
    return { seed: null, repeated };
  }

  if (skus.length < 2) {
    return { seed: { name: names[0] ?? '', skus, values: [] }, repeated: [] };
  }

  const options = readOptions(names);

  return {
    seed: {
      name: options?.product ?? '',
      skus,
      values: options?.values ?? names,
    },
    repeated: [],
  };
}

function isSoldAsMade(row: EditorRow): boolean {
  return (
    row.active &&
    JSON.stringify(toMatchingPolicy(row)) === JSON.stringify(NEW_POLICY)
  );
}

export function isAsMade(
  {
    info: { name, fulfillmentKind, productInfo, categoryIds, ...info },
    photos,
    description,
    descriptionHtml,
    groups,
    rows,
  }: EditorDraft,
  rules: PricingRulesResponseDto | null
): boolean {
  return (
    (rules === null || readTablePrices(rules, []).editable) &&
    isUnnamed(name) &&
    fulfillmentKind === 'physical' &&
    !Object.values(info).some(Boolean) &&
    !Object.values(productInfo).some(Boolean) &&
    !description &&
    !descriptionHtml &&
    [categoryIds, photos, groups].every((list) => list.length === 0) &&
    rows.every(
      (row) =>
        row.price === null &&
        row.membershipPrice === null &&
        !row.sku &&
        !row.bundle &&
        isSoldAsMade(row)
    )
  );
}

export function applySeed(draft: EditorDraft, seed: EditorSeed): EditorDraft {
  const named = { ...draft, info: { ...draft.info, name: seed.name } };

  if (seed.skus.length === 0) {
    return named;
  }

  if (seed.values.length === 0) {
    return {
      ...named,
      rows: draft.rows.map((row) => withSku(row, seed.skus[0])),
    };
  }

  const added = addGroup(draft);
  const groupId = added.groups[added.groups.length - 1].clientId;
  const { groups, rows, gone } = addValues(
    renameGroup(added, groupId, GROUP_NAME),
    groupId,
    seed.values
  );

  return {
    ...named,
    groups,
    gone,
    rows: rows.map((row, index) => withSku(row, seed.skus[index] ?? null)),
  };
}
