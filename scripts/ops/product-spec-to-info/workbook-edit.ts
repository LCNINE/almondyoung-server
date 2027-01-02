import type { Workbook } from 'exceljs';
import {
  PRODUCT_COLUMNS,
  PRODUCT_INFO_COLUMN_KEYS,
} from '../../../apps/core/src/modules/catalog/operations/bulk-session/services/form-export.sheets';
import { toProposal } from './proposal';

const labelOf = (key: string): string => {
  const column = PRODUCT_COLUMNS.find((c) => c.key === key);

  if (!column) throw new Error(`양식에 없는 열: ${key}`);

  return column.label;
};

const INFO_LABELS = Object.fromEntries(
  Object.entries(PRODUCT_INFO_COLUMN_KEYS).map(([infoKey, column]) => [infoKey, labelOf(column)]),
) as Record<keyof typeof PRODUCT_INFO_COLUMN_KEYS, string>;

/** 이 작업이 바꿔도 되는 열. 검토 단계에서 이것 말고 바뀐 칸이 있으면 세션을 취소한다. */
export const ALLOWED_CHANGE_LABELS = new Set([labelOf('description'), labelOf('brand'), ...Object.values(INFO_LABELS)]);

export type WorkbookEdit = { edited: number; skipped: Map<string, number> };

// 내려받은 양식의 상품 행마다 현재 값으로 다시 계산한다. 계산 결과가 없는 행은 건드리지 않는다
export function editProductSheet(workbook: Workbook): WorkbookEdit {
  const sheet = workbook.getWorksheet('상품');

  if (!sheet) throw new Error('양식에 상품 시트가 없다');

  const columnByLabel = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, col) => columnByLabel.set(cell.text.trim(), col));

  const column = (label: string): number => {
    const index = columnByLabel.get(label);

    if (index === undefined) throw new Error(`상품 시트에 ${label} 열이 없다 — core 가 새 양식으로 배포됐는지 확인`);

    return index;
  };

  const result: WorkbookEdit = { edited: 0, skipped: new Map() };

  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const text = (label: string): string => row.getCell(column(label)).text ?? '';
    const rowKey = text(labelOf('rowKey'));

    if (rowKey.trim() === '') continue;

    const productInfo = Object.fromEntries(
      Object.entries(INFO_LABELS)
        .map(([key, label]) => [key, text(label)])
        .filter(([, value]) => value.trim() !== ''),
    );
    const proposal = toProposal({
      master_id: rowKey,
      version_id: '',
      name: text(labelOf('name')),
      description: text(labelOf('description')),
      brand: text(labelOf('brand')),
      product_info: productInfo,
    });

    if ('skip' in proposal) {
      result.skipped.set(proposal.skip, (result.skipped.get(proposal.skip) ?? 0) + 1);
      continue;
    }

    row.getCell(column(labelOf('description'))).value = proposal.description;
    if (proposal.brand) row.getCell(column(labelOf('brand'))).value = proposal.brand;

    for (const key of proposal.filledKeys) {
      if (key === 'brand') continue;

      row.getCell(column(INFO_LABELS[key as keyof typeof INFO_LABELS])).value = proposal.productInfo[key];
    }

    result.edited++;
  }

  return result;
}
