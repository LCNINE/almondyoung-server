export type CsvCell = string | number | null;

/** 스프레드시트가 수식으로 실행하는 첫 글자(OWASP CSV Injection). 이런 문자열 셀은 앞에 `'` 를 붙여 글자로 둔다. */
const FORMULA_START = /^[=+\-@\t\r]/;

function cellText(cell: CsvCell): string {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell);
  const text = FORMULA_START.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * RFC 4180 CSV. 맨 앞 BOM 은 엑셀이 한글을 UTF-8 로 읽게 하고, 줄 끝은 CRLF 다.
 * 숫자 셀은 그대로 둬 음수·합계 계산이 살아 있다 — 수식 막기는 문자열 셀에만 한다.
 */
export function buildCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [header, ...rows].map((row) => row.map(cellText).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** 브라우저에서 CSV 문자열을 파일로 내려받는다. */
export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
