import { readStockState, type StockListState } from './stock-query';

const WAREHOUSE_KEY = 'inventory-status:warehouseId';
const SAVED_KEY = 'inventory-status:savedSearches';
const TO_QUEUE_KEY = 'inventory-status:inboundToLabelQueue';

export type SavedSearch = { name: string; query: string };

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);

    return true;
  } catch {
    return false;
  }
}

export const readSavedWarehouse = () => read(WAREHOUSE_KEY);
export const saveWarehouse = (id: string) => write(WAREHOUSE_KEY, id);

export const readToQueue = () => read(TO_QUEUE_KEY) !== '0';
export const saveToQueue = (on: boolean) => write(TO_QUEUE_KEY, on ? '1' : '0');

function isSavedSearch(value: unknown): value is SavedSearch {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'query' in value &&
    typeof value.query === 'string'
  );
}

export function readSavedSearches(): SavedSearch[] {
  try {
    const list: unknown = JSON.parse(read(SAVED_KEY) ?? '[]');

    return Array.isArray(list) ? list.filter(isSavedSearch) : [];
  } catch {
    return [];
  }
}

export const saveSearches = (list: SavedSearch[]) =>
  write(SAVED_KEY, JSON.stringify(list));

export function savedSearchState(
  saved: SavedSearch,
  warehouseId: string | undefined
): StockListState {
  return {
    ...readStockState(new URLSearchParams(saved.query)),
    warehouseId,
    page: 1,
  };
}
