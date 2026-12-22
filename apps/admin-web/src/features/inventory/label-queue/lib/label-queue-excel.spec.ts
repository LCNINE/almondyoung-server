import * as XLSX from 'xlsx';
import type { LabelQueueLine } from '@/lib/api/domains/inventory/label-queue.client';
import { labelQueueRows, labelQueueWorkbook } from './label-queue-excel';

const line = (over: Partial<LabelQueueLine>): LabelQueueLine => ({
  id: 'l1',
  skuId: 's1',
  skuCode: 'SKU-1',
  barcode: '0880000000011',
  productName: '젤 네일',
  optionName: '레드',
  supplierName: '가나상사',
  received: true,
  copies: 3,
  deleted: false,
  createdAt: '2026-12-21T00:00:00Z',
  ...over,
});

it('writes the screen columns with 입고 or 미입고', () => {
  expect(
    labelQueueRows([
      line({}),
      line({
        id: 'l2',
        barcode: null,
        skuCode: 'SKU-2',
        supplierName: null,
        received: false,
        copies: 5,
      }),
    ])
  ).toEqual([
    ['바코드번호', '공급처명', '상품명', '옵션내용', '입고여부', '매수'],
    ['0880000000011', '가나상사', '젤 네일', '레드', '입고', 3],
    ['SKU-2', '', '젤 네일', '레드', '미입고', 5],
  ]);
});

it('keeps the barcode as text so leading zeros stay', () => {
  const sheet = labelQueueWorkbook([line({ barcode: '0012345' })]).Sheets[
    '인쇄대기'
  ];

  expect(sheet['A2']).toMatchObject({ t: 's', v: '0012345' });
  expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })[1]).toEqual([
    '0012345',
    '가나상사',
    '젤 네일',
    '레드',
    '입고',
    3,
  ]);
});
