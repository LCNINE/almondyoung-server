import type { PriceField } from '../model/money';

export function cellId(field: PriceField | 'stock', key: string): string {
  return `editor-${field}-${key}`;
}
