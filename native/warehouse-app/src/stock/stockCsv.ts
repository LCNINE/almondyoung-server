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

const escape = (text: string): string => {
  if (!/[",\r\n]/.test(text)) {
    return text;
  }

  return `"${text.replace(/"/g, '""')}"`;
};

const text = (value: string | null): string => {
  const raw = value ?? '';

  if (/^[=+\-@\t\r]/.test(raw)) {
    return escape(`'${raw}`);
  }

  return escape(raw);
};

const count = (value: number | null): string =>
  value === null ? '' : String(value);

const code = (value: string | null): string => {
  if (!value) {
    return '';
  }

  const formula = `="${value.replace(/"/g, '""')}"`;

  if (/[",\r\n]/.test(value)) {
    return escape(formula);
  }

  return formula;
};

export function stockCsv(
  rows: Array<{ group: StockGroup; sku: StockSku }>
): string {
  const lines = rows.map(({ group, sku }) =>
    [
      text(group.groupName),
      text(sku.skuName),
      code(group.groupCode),
      text(sku.shelfPosition),
      count(sku.currentQuantity),
      count(sku.safetyStock),
      count(sku.unshippedQuantity),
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
