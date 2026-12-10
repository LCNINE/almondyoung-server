import { BadRequestError } from '@app/shared';
import type { ProductAddon } from '../../../schema/catalog.schema';
import type { PrefillRow } from './form-export.types';

export const ADDON_NONE = '없음';

export const ADDON_ROW_NUMBER_KEY = 'rowNumber';

const WHOLE_NUMBER = /^\d{1,9}$/;

export type AddonRefLookup =
  | { masterId: string; variantIdByCombination: ReadonlyMap<string, string> }
  | { error: string };

export interface AddonRefContext {
  lookup(ref: string): AddonRefLookup | undefined;
}

export interface AddonLink {
  masterRef: string;
  combination: string | null;
  label: string | null;
  sortOrder: number;
  masterId: string;
  variantId: string;
  rowNumber: number | null;
}

export type AddonRowsResult = { links: AddonLink[] } | { clear: true } | { errors: string[] };

const cell = (row: PrefillRow, key: string): string => (row[key] ?? '').trim();
const refOf = (row: PrefillRow): string => cell(row, 'linkedProduct');
const comboOf = (row: PrefillRow): string => cell(row, 'combination');
const labelOf = (row: PrefillRow): string => cell(row, 'label');

function rowNumberOf(row: PrefillRow): number | null {
  const value = cell(row, ADDON_ROW_NUMBER_KEY);

  return WHOLE_NUMBER.test(value) ? Number(value) : null;
}

const MAX_LISTED_ROWS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatAddonRowNumbers(rowNumbers: number[]): string {
  const listed = rowNumbers.slice(0, MAX_LISTED_ROWS).join(', ');
  const rest = rowNumbers.length - MAX_LISTED_ROWS;

  return rest > 0 ? `${listed}행 외 ${rest}행` : `${listed}행`;
}

export function addonRowError(rowNumbers: number[], message: string): string {
  if (rowNumbers.length === 0) return `[선택옵션] ${message}`;

  return `[선택옵션 ${formatAddonRowNumbers(rowNumbers)}] ${message}`;
}

export function addonRowNumbersOf(rows: PrefillRow[]): number[] {
  return rows.map(rowNumberOf).filter((n): n is number => n !== null);
}

function at(rows: PrefillRow[]): string {
  const numbers = addonRowNumbersOf(rows);

  return numbers.length > 0 ? `${formatAddonRowNumbers(numbers)}: ` : '';
}

function orderOf(row: PrefillRow): number {
  const value = cell(row, 'sortOrder');

  return WHOLE_NUMBER.test(value) ? Number(value) : Number.POSITIVE_INFINITY;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareRows(a: PrefillRow, b: PrefillRow): number {
  const oa = orderOf(a);
  const ob = orderOf(b);
  if (oa !== ob) return oa < ob ? -1 : 1;

  return compareText(refOf(a), refOf(b)) || compareText(comboOf(a), comboOf(b)) || compareText(labelOf(a), labelOf(b));
}

const isNoneRow = (row: PrefillRow): boolean => refOf(row) === ADDON_NONE;

export function addonFormatErrors(rows: PrefillRow[]): string[] {
  const noneRows = rows.filter(isNoneRow);
  if (noneRows.length > 0 && noneRows.length < rows.length) {
    return [`${at(rows)}없음 행과 연결 행을 함께 쓸 수 없습니다. 연결을 모두 끊으려면 없음 한 행만 남겨 주세요.`];
  }

  const errors: string[] = [];
  for (const row of rows) {
    const sortOrder = cell(row, 'sortOrder');
    if (sortOrder !== '' && !WHOLE_NUMBER.test(sortOrder))
      errors.push(`${at([row])}정렬은 0 이상 정수여야 합니다: ${sortOrder}`);
    if (refOf(row) === '') errors.push(`${at([row])}연결상품이 비었습니다.`);
  }

  return errors;
}

function variantOf(
  found: { variantIdByCombination: ReadonlyMap<string, string> },
  combination: string,
): string | undefined {
  const byCombination = found.variantIdByCombination.get(combination);
  if (byCombination) return byCombination;

  return [...found.variantIdByCombination.values()].find((variantId) => variantId === combination);
}

export function readAddonRows(rows: PrefillRow[], ctx: AddonRefContext): AddonRowsResult {
  const formatErrors = addonFormatErrors(rows);
  if (formatErrors.length > 0) return { errors: formatErrors };

  if (rows.length > 0 && rows.every(isNoneRow)) return { clear: true };

  const errors: string[] = [];
  const resolved: Array<{ row: PrefillRow; masterId: string; variantId: string }> = [];
  for (const row of rows) {
    const ref = refOf(row);
    const found = ctx.lookup(ref);
    if (!found) {
      errors.push(
        `${at([row])}연결상품을 찾을 수 없습니다: ${ref}. 같은 파일의 상품키나 등록된 상품코드를 적어 주세요.`,
      );
      continue;
    }
    if ('error' in found) {
      errors.push(`${at([row])}${found.error}`);
      continue;
    }

    const combination = comboOf(row);
    const variantId = variantOf(found, combination);
    if (!variantId) {
      errors.push(
        combination === ''
          ? `${at([row])}옵션이 있는 상품은 연결조합을 적어 주세요.`
          : UUID.test(combination)
            ? `${at([row])}연결한 품목을 찾을 수 없습니다: ${combination}. 연결상품에서 빠진 품목이면 이 행을 지워 주세요.`
            : `${at([row])}연결상품에 없는 연결조합입니다: ${combination}. 연결상품의 조합 시트 값을 그대로 붙여 넣어 주세요.`,
      );
      continue;
    }

    resolved.push({ row, masterId: found.masterId, variantId });
  }

  const byVariant = new Map<string, PrefillRow[]>();
  for (const item of resolved) byVariant.set(item.variantId, [...(byVariant.get(item.variantId) ?? []), item.row]);
  for (const sameRows of byVariant.values()) {
    if (sameRows.length > 1) errors.push(`${at(sameRows)}같은 연결을 두 번 적었습니다: ${refOf(sameRows[0])}`);
  }

  if (errors.length > 0) return { errors };

  const links = [...resolved]
    .sort((a, b) => compareRows(a.row, b.row))
    .map(({ row, masterId, variantId }, index) => ({
      masterRef: refOf(row),
      combination: comboOf(row) || null,
      label: labelOf(row) || null,
      sortOrder: index,
      masterId,
      variantId,
      rowNumber: rowNumberOf(row),
    }));

  return { links };
}

// 없음 묶음은 연결 없는 상품·옛 양식 스냅샷과 같은 빈 값이다
export function canonicalAddons(rows: PrefillRow[]): string {
  if (rows.every(isNoneRow)) return '';

  return [...rows]
    .sort(compareRows)
    .map((row) => [refOf(row), comboOf(row), labelOf(row)].map(encodeURIComponent).join('='))
    .join(';');
}

export function parseCanonicalAddons(
  canonical: string,
): Array<{ masterRef: string; combination: string | null; label: string | null }> {
  if (canonical === '') return [];

  return canonical.split(';').map((entry) => {
    const parts = entry.split('=');
    if (parts.length !== 3 || parts[0] === '') {
      throw new BadRequestError('선택옵션 값을 읽지 못했습니다. 양식을 다시 받아 주세요.');
    }
    const [masterRef, combination, label] = parts.map(decodeURIComponent);

    return { masterRef, combination: combination || null, label: label || null };
  });
}

export function formatAddons(canonical: string): string {
  if (canonical === '') return '(없음)';

  return parseCanonicalAddons(canonical)
    .map(
      (link) =>
        `${link.masterRef}${link.combination ? ` [${link.combination}]` : ''}${link.label ? ` (${link.label})` : ''}`,
    )
    .join(', ');
}

export function addonPrefillRows(
  addons: ProductAddon[],
  resolveRef: (addon: ProductAddon) => { ref: string; combination: string } | undefined,
): PrefillRow[] {
  const rows: PrefillRow[] = [];
  for (const addon of [...addons].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const resolved = resolveRef(addon);
    if (!resolved) continue;

    rows.push({
      linkedProduct: resolved.ref,
      combination: resolved.combination,
      label: addon.label ?? '',
      sortOrder: String(rows.length + 1),
    });
  }

  return rows;
}
