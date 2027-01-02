import type { SaleMode } from './editor-row';

export const SALE_MODES: { value: SaleMode; label: string }[] = [
  { value: 'stock', label: '재고만큼만 판매' },
  { value: 'backorder', label: '재고 없어도 주문 받기' },
  { value: 'comingSoon', label: '출시 예정' },
  { value: 'soldOut', label: '품절로 표시' },
];

export function findSaleMode(value: string): SaleMode | undefined {
  return SALE_MODES.find((mode) => mode.value === value)?.value;
}

export function labelOfSaleMode(value: SaleMode): string {
  return SALE_MODES.find((mode) => mode.value === value)?.label ?? '';
}
