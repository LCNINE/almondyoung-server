import { Workbook } from 'exceljs';
import { PRODUCT_COLUMNS } from '../../../apps/core/src/modules/catalog/operations/bulk-session/services/form-export.sheets';
import { ALLOWED_CHANGE_LABELS, editProductSheet } from './workbook-edit';

const SPEC_BODY = [
  '## 제품 특징',
  '설명',
  '',
  '## 상세 스펙',
  '| 항목 | 내용 |',
  '| --- | --- |',
  '| 브랜드 | 백억언니 |',
  '| 원산지 | 일본 |',
  '| 구성 | 1EA |',
].join('\n');

function workbookWith(rows: Record<string, string>[]): Workbook {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('상품');
  sheet.addRow(PRODUCT_COLUMNS.map((c) => c.label));
  for (const row of rows) sheet.addRow(PRODUCT_COLUMNS.map((c) => row[c.key] ?? ''));

  return workbook;
}

const cell = (workbook: Workbook, rowNumber: number, key: string): string =>
  workbook
    .getWorksheet('상품')!
    .getRow(rowNumber)
    .getCell(PRODUCT_COLUMNS.findIndex((c) => c.key === key) + 1).text;

describe('editProductSheet', () => {
  it('빈 칸만 채우고 본문 스펙 표를 지운다. 값이 있던 칸은 그대로다', () => {
    const workbook = workbookWith([
      { rowKey: 'P-000001', name: '스티커', description: SPEC_BODY, infoOrigin: '한국' },
      { rowKey: 'P-000002', name: '스펙 없음', description: '## 제품 특징\n설명' },
    ]);

    const result = editProductSheet(workbook);

    expect(result.edited).toBe(1);
    expect(cell(workbook, 2, 'brand')).toBe('백억언니');
    expect(cell(workbook, 2, 'infoComposition')).toBe('1EA');
    expect(cell(workbook, 2, 'infoOrigin')).toBe('한국');
    expect(cell(workbook, 2, 'description')).not.toContain('상세 스펙');
    expect(cell(workbook, 3, 'description')).toBe('## 제품 특징\n설명');
  });

  it('바꿔도 되는 열은 상세설명·브랜드·상품정보뿐이다', () => {
    expect(ALLOWED_CHANGE_LABELS.has('상세설명')).toBe(true);
    expect(ALLOWED_CHANGE_LABELS.has('구성')).toBe(true);
    expect(ALLOWED_CHANGE_LABELS.has('판매가')).toBe(false);
    expect(ALLOWED_CHANGE_LABELS.has('소재')).toBe(false);
  });
});
