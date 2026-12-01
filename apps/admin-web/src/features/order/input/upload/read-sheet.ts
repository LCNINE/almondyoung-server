import * as XLSX from 'xlsx';

export type SheetRow = {
  /** 엑셀의 행 번호 */
  rowNo: number;
  cells: string[];
  /** 위 칸과 병합되어 값을 옮겨 온 열 */
  copied: ReadonlySet<number>;
  /** 지수로 바뀌어 원래 번호를 알 수 없는 열 */
  broken: ReadonlySet<number>;
};

export class SheetReadError extends Error {}

const READ_FAILED =
  '파일을 읽지 못했습니다. xlsx, xls, csv 파일인지 확인해 주세요.';
// 엑셀 숫자는 15자리까지만 정확하다
const EXACT_LIMIT = 1e15;
const EXPONENT = /^\d(?:\.\d+)?E\+\d{1,3}$/i;

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr', { fatal: true }).decode(bytes);
  }
}

function openWorkbook(data: ArrayBuffer, fileName: string): XLSX.WorkBook {
  const bytes = new Uint8Array(data);
  const isWorkbook =
    (bytes[0] === 0x50 && bytes[1] === 0x4b) ||
    (bytes[0] === 0xd0 && bytes[1] === 0xcf);

  if (isWorkbook) {
    return XLSX.read(bytes, { type: 'array', cellNF: true });
  }

  const text = decodeText(bytes).replace(/^﻿/, '');
  const isHtml = text.trimStart().startsWith('<');

  if (!isHtml && !/\.(csv|txt)$/i.test(fileName)) {
    throw new SheetReadError(READ_FAILED);
  }

  if (!isHtml && (text.match(/"/g)?.length ?? 0) % 2 === 1) {
    throw new SheetReadError(
      '닫히지 않은 따옴표(")가 있습니다. 파일을 고친 뒤 다시 올려 주세요.'
    );
  }

  return XLSX.read(text, { type: 'string', raw: true });
}

const pad = (value: number) => String(value).padStart(2, '0');

function numberText(
  cell: XLSX.CellObject,
  value: number,
  date1904: boolean
): string {
  const shown = cell.w ?? '';

  if (typeof cell.z === 'string' && XLSX.SSF.is_date(cell.z)) {
    const date = XLSX.SSF.parse_date_code(value, { date1904 });

    if (date) {
      return `${date.y}-${pad(date.m)}-${pad(date.d)}`;
    }
  }

  // 서식으로 앞자리 0이나 하이픈을 넣은 우편번호와 전화번호
  if (/^0\d/.test(shown) || /\d-\d/.test(shown)) {
    return shown;
  }

  return Number.isInteger(value) ? value.toFixed(0) : String(value);
}

function textOf(
  cell: XLSX.CellObject,
  date1904: boolean
): { text: string; broken: boolean } {
  if (cell.t === 'e') {
    return { text: cell.w ?? '#VALUE!', broken: false };
  }

  if (cell.v === undefined || cell.v === null) {
    return { text: '', broken: false };
  }

  if (typeof cell.v === 'number') {
    return {
      text: numberText(cell, cell.v, date1904),
      broken: Math.abs(cell.v) >= EXACT_LIMIT,
    };
  }

  const text = String(cell.v).trim();

  return { text, broken: EXPONENT.test(text) };
}

function readRows(sheet: XLSX.WorkSheet, date1904: boolean): SheetRow[] {
  const rows = new Map<
    number,
    { cells: string[]; copied: Set<number>; broken: Set<number> }
  >();
  const rowAt = (r: number) => {
    const found = rows.get(r) ?? {
      cells: [],
      copied: new Set<number>(),
      broken: new Set<number>(),
    };

    rows.set(r, found);

    return found;
  };

  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!')) {
      continue;
    }

    const cell: XLSX.CellObject = sheet[address];
    const { text, broken } = textOf(cell, date1904);

    if (!text) {
      continue;
    }

    const { r, c } = XLSX.utils.decode_cell(address);
    const row = rowAt(r);

    row.cells[c] = text;

    if (broken) {
      row.broken.add(c);
    }
  }

  const last = [...rows.keys()].reduce((a, b) => Math.max(a, b), -1);

  for (const { s, e } of sheet['!merges'] ?? []) {
    const origin = rows.get(s.r);
    const text = origin?.cells[s.c];

    if (!origin || !text) {
      continue;
    }

    for (let r = s.r + 1; r <= Math.min(e.r, last); r += 1) {
      const row = rowAt(r);

      row.cells[s.c] = text;
      row.copied.add(s.c);

      if (origin.broken.has(s.c)) {
        row.broken.add(s.c);
      }
    }
  }

  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([r, { cells, copied, broken }]) => ({
      rowNo: r + 1,
      cells: Array.from(cells, (text) => text ?? ''),
      copied,
      broken,
    }));
}

/** 내용이 있는 첫 시트를 글자로 읽는다. 빈 행은 버리되 엑셀의 행 번호는 지킨다 */
export function readSheet(data: ArrayBuffer, fileName: string): SheetRow[] {
  let workbook: XLSX.WorkBook;

  try {
    workbook = openWorkbook(data, fileName);
  } catch (error) {
    throw error instanceof SheetReadError
      ? error
      : new SheetReadError(READ_FAILED);
  }

  for (const name of workbook.SheetNames) {
    const rows = readRows(
      workbook.Sheets[name],
      workbook.Workbook?.WBProps?.date1904 ?? false
    );

    if (rows.length > 0) {
      return rows;
    }
  }

  throw new SheetReadError('파일에 내용이 없습니다.');
}
