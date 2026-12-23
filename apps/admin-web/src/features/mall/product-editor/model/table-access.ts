import type { LoadedEditor } from '../lib/save-plan';
import { readTablePrices } from './price-rules';

export type StockAccess = 'edit' | 'read' | 'unknown';

export type PriceAccess = StockAccess | 'rules' | 'rulesRead';

export function readPriceAccess(
  rules: LoadedEditor['rules'],
  blocked: boolean
): PriceAccess {
  if (!rules) {
    return 'unknown';
  }

  if (!readTablePrices(rules, []).editable) {
    return blocked ? 'rulesRead' : 'rules';
  }

  return blocked ? 'read' : 'edit';
}

export function readStockAccess(
  matchings: LoadedEditor['matchings'],
  blocked: boolean
): StockAccess {
  if (!matchings) {
    return 'unknown';
  }

  return blocked ? 'read' : 'edit';
}
