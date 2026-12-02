import * as XLSX from 'xlsx';
import { readSheet, SheetReadError } from './read-sheet';

const bytesOf = (sheet: XLSX.WorkSheet, bookType: XLSX.BookType = 'xlsx') => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '발주서');
  const buffer: Buffer = XLSX.write(workbook, { type: 'buffer', bookType });

  return new Uint8Array(buffer).buffer;
};
const csv = (text: string) =>
  new Uint8Array(new TextEncoder().encode(text)).buffer;

describe('발주서 읽기', () => {
  it('1904 날짜 체계와 계산 오류를 그대로 읽지 않는다', () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([[44895, 1]]);
    sheet.A1.z = 'yyyy-mm-dd';
    sheet.B1 = { t: 'e', v: 15 };
    XLSX.utils.book_append_sheet(workbook, sheet, '발주서');
    workbook.Workbook = { WBProps: { date1904: true } };
    const buffer: Buffer = XLSX.write(workbook, {
      type: 'buffer',
      bookType: 'xlsx',
    });

    const [row] = readSheet(new Uint8Array(buffer).buffer, 'a.xlsx');

    expect(row.cells).toEqual(['2026-12-01', '#VALUE!']);
  });

  it.each(['xlsx', 'xls'] as const)(
    '%s 의 앞자리 0, 긴 번호, 날짜를 글자로 읽는다',
    (bookType) => {
      const sheet = XLSX.utils.aoa_to_sheet([
        ['주문번호', '우편번호', '휴대폰', '주문일자', '금액'],
        [202612010001, 1234, 1012345678, 46357, 24000],
        ['A-1', '01234', '010-1234-5678', '2026-12-01', '24,000'],
      ]);
      sheet.B2.z = '00000';
      sheet.D2.z = 'yyyy-mm-dd';
      sheet.E2.z = '#,##0';

      const rows = readSheet(bytesOf(sheet, bookType), `a.${bookType}`);

      expect(rows[1].cells).toEqual([
        '202612010001',
        '01234',
        '1012345678',
        '2026-12-01',
        '24000',
      ]);
      expect(rows[2].cells).toEqual([
        'A-1',
        '01234',
        '010-1234-5678',
        '2026-12-01',
        '24,000',
      ]);
      expect(rows[1].broken.size).toBe(0);
    }
  );

  it('정확히 알 수 없는 번호를 표시한다', () => {
    const rows = readSheet(
      bytesOf(XLSX.utils.aoa_to_sheet([[2026120100011234], ['2.02612E+15']])),
      'a.xlsx'
    );

    expect(rows.map((row) => row.broken.has(0))).toEqual([true, true]);
  });

  it('빈 행을 버려도 행 번호를 지키고 세로 병합 값을 아래로 채운다', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['번호', '상품', '금액'],
      [],
      ['A-1', '가', 100],
      [null, '나', null],
    ]);
    sheet['!merges'] = [XLSX.utils.decode_range('A3:A4')];

    const rows = readSheet(bytesOf(sheet), 'a.xlsx');

    expect(rows.map((row) => row.rowNo)).toEqual([1, 3, 4]);
    expect(rows[2].cells).toEqual(['A-1', '나']);
    expect(rows[2].copied.has(0)).toBe(true);
  });

  it('CSV 는 UTF-8 과 EUC-KR 을 모두 읽고 글자를 바꾸지 않는다', () => {
    const utf8 = readSheet(
      csv('﻿주문번호,우편번호\r\n1,01234\r\n"a, b","""큰"""'),
      'a.csv'
    );
    // '가' 의 EUC-KR
    const eucKr = readSheet(
      new Uint8Array([0xb0, 0xa1, 0x2c, 0x30, 0x31]).buffer,
      'a.csv'
    );

    expect(utf8.map((row) => row.cells)).toEqual([
      ['주문번호', '우편번호'],
      ['1', '01234'],
      ['a, b', '"큰"'],
    ]);
    expect(eucKr[0].cells).toEqual(['가', '01']);
  });

  it('닫히지 않은 따옴표와 엑셀이 아닌 파일은 거절한다', () => {
    expect(() => readSheet(csv('a,"b\r\nc,d'), 'a.csv')).toThrow('따옴표');
    expect(() => readSheet(csv('hello'), 'a.xlsx')).toThrow(SheetReadError);
    expect(() => readSheet(csv(''), 'a.csv')).toThrow('내용이 없습니다');
  });
});
