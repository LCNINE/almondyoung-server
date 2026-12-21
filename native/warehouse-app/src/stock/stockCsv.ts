import type { StockGroup, StockSku } from './types';

export const CSV_HEADER = [
  '상품명',
  '옵션명',
  '상품코드',
  '위치',
  '현재재고',
  '안정재고',
  '미발송',
  '바코드',
];

const cell = (value: string | number | null | undefined): string => {
  const text = value === null || value === undefined ? '' : String(value);

  if (!/[",\r\n]/.test(text)) {
    return text;
  }

  return `"${text.replace(/"/g, '""')}"`;
};

const code = (value: string | null): string => {
  if (!value) {
    return '';
  }

  if (/[",\r\n]/.test(value)) {
    return cell(value);
  }

  return `="${value}"`;
};

export function stockCsv(
  rows: Array<{ group: StockGroup; sku: StockSku }>
): string {
  const lines = rows.map(({ group, sku }) =>
    [
      cell(group.groupName),
      cell(sku.skuName),
      code(group.groupCode),
      cell(sku.shelfPosition),
      cell(sku.currentQuantity),
      cell(sku.safetyStock),
      cell(sku.unshippedQuantity),
      code(sku.barcodes.join('/')),
    ].join(',')
  );

  return `\uFEFF${[CSV_HEADER.join(','), ...lines].join('\r\n')}`;
}

const two = (n: number) => String(n).padStart(2, '0');

export function csvFileName(warehouseName: string, now: Date): string {
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}`;
  const safe = warehouseName.replace(/[\\/:*?"<>|]/g, '_');

  return `재고현황_${safe}_${day}-${time}.csv`;
}
