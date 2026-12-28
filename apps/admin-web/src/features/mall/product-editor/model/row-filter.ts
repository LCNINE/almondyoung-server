import type { EditorRow } from './editor-row';
import type { RowPhoto } from './option-photos';

export type RowFilter = 'all' | 'price' | 'stock' | 'photo';

export type RowPhotos = ReadonlyMap<string, RowPhoto>;

export function isPriceEmpty(row: EditorRow): boolean {
  return row.active && (row.price === null || row.price <= 0);
}

export function isStockEmpty(row: EditorRow): boolean {
  return row.active && !row.sku && !row.bundle;
}

function matchesFilter(
  row: EditorRow,
  photos: RowPhotos,
  filter: RowFilter
): boolean {
  switch (filter) {
    case 'price':
      return isPriceEmpty(row);
    case 'stock':
      return isStockEmpty(row);
    case 'photo':
      return !photos.get(row.key)?.photoId;
    default:
      return true;
  }
}

function toSearchText(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s[\]()/·]/g, '');
}

export function findHiddenKeys(
  rows: EditorRow[],
  photos: RowPhotos,
  query: string,
  filter: RowFilter
): ReadonlySet<string> {
  const text = toSearchText(query);

  return new Set(
    rows
      .filter(
        (row) =>
          !toSearchText(row.label).includes(text) ||
          !matchesFilter(row, photos, filter)
      )
      .map((row) => row.key)
  );
}

export function countFilters(
  rows: EditorRow[],
  photos: RowPhotos
): Record<RowFilter, number> {
  const count = (filter: RowFilter) =>
    rows.filter((row) => matchesFilter(row, photos, filter)).length;

  return {
    all: rows.length,
    price: count('price'),
    stock: count('stock'),
    photo: count('photo'),
  };
}
