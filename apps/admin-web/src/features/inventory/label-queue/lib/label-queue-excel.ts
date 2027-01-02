import * as XLSX from 'xlsx';
import type { LabelQueueLine } from '@/lib/api/domains/inventory/label-queue.client';

export const LABEL_QUEUE_HEADER = [
  '바코드번호',
  '공급처명',
  '상품명',
  '옵션내용',
  '입고여부',
  '매수',
] as const;

export function labelQueueRows(
  lines: readonly LabelQueueLine[]
): (string | number)[][] {
  return [
    [...LABEL_QUEUE_HEADER],
    ...lines.map((l) => [
      l.barcode ?? l.skuCode,
      l.supplierName ?? '',
      l.productName,
      l.optionName,
      l.received ? '입고' : '미입고',
      l.copies,
    ]),
  ];
}

export function labelQueueWorkbook(
  lines: readonly LabelQueueLine[]
): XLSX.WorkBook {
  const sheet = XLSX.utils.aoa_to_sheet(labelQueueRows(lines));

  sheet['!cols'] = [
    { wch: 18 },
    { wch: 16 },
    { wch: 34 },
    { wch: 24 },
    { wch: 8 },
    { wch: 6 },
  ];

  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, sheet, '인쇄대기');

  return workbook;
}

export function downloadLabelQueueExcel(
  lines: readonly LabelQueueLine[]
): void {
  const today = new Date()
    .toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })
    .replace(/-/g, '');

  XLSX.writeFile(labelQueueWorkbook(lines), `바코드인쇄대기_${today}.xlsx`);
}
