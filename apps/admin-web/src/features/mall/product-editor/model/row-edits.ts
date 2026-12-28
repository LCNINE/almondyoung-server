import type { EditorRow, SaleMode } from './editor-row';
import type { NamedSku } from './match-sku';
import type { PriceChange } from './money';
import { isSame, pickLinks } from './option-values';
import { changeSaleMode } from './sale-mode';
import { isUnlinked, withSku } from './stock-links';

export type FillValues = PriceChange & { saleMode?: SaleMode };

function withChange(row: EditorRow, change: Partial<EditorRow>): EditorRow {
  const next = { ...row, ...change };

  return JSON.stringify(next) === JSON.stringify(row) ? row : next;
}

export function fillRows(
  rows: EditorRow[],
  keys: ReadonlySet<string>,
  { saleMode, ...prices }: FillValues
): EditorRow[] {
  return rows.map((row) => {
    if (!keys.has(row.key)) {
      return row;
    }

    const priced = withChange(row, prices);

    return saleMode ? changeSaleMode(priced, saleMode) : priced;
  });
}

export function pastePrices(
  rows: EditorRow[],
  changes: ReadonlyMap<string, PriceChange>
): EditorRow[] {
  return rows.map((row) => {
    const change = changes.get(row.key);

    return change ? withChange(row, change) : row;
  });
}

function revertRow(
  row: EditorRow,
  old: EditorRow,
  edited: EditorRow
): EditorRow {
  const isModeUndone =
    old.saleMode !== edited.saleMode && row.saleMode === edited.saleMode;
  const next = isModeUndone ? changeSaleMode(row, old.saleMode) : { ...row };

  if (row.price === edited.price) {
    next.price = old.price;
  }

  if (row.membershipPrice === edited.membershipPrice) {
    next.membershipPrice = old.membershipPrice;
  }

  if (!isSame(pickLinks, old, edited) && isSame(pickLinks, row, edited)) {
    return { ...next, ...pickLinks(old) };
  }

  return next;
}

export function linkSkus(
  rows: EditorRow[],
  skus: ReadonlyMap<string, NamedSku>
): EditorRow[] {
  return rows.map((row) => {
    const sku = skus.get(row.key);

    return sku && isUnlinked(row) ? withSku(row, sku) : row;
  });
}

export function revertRows(
  rows: EditorRow[],
  before: EditorRow[],
  after: EditorRow[]
): EditorRow[] {
  const beforeByKey = new Map(before.map((row) => [row.key, row]));
  const afterByKey = new Map(after.map((row) => [row.key, row]));

  return rows.map((row) => {
    const old = beforeByKey.get(row.key);
    const edited = afterByKey.get(row.key);

    return old && edited && old !== edited ? revertRow(row, old, edited) : row;
  });
}
