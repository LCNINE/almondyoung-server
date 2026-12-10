import { buildCsv } from './build-csv';

const BOM = '﻿';

describe('buildCsv', () => {
  it('starts with a BOM so spreadsheet apps read UTF-8 and ends every line with CRLF', () => {
    expect(buildCsv(['이름', '금액'], [['김하나', 1000]])).toBe(`${BOM}이름,금액\r\n김하나,1000\r\n`);
  });

  it('quotes cells that hold a comma, a quote or a line break', () => {
    expect(buildCsv(['a'], [['x,y'], ['say "hi"'], ['line\nbreak']])).toBe(
      `${BOM}a\r\n"x,y"\r\n"say ""hi"""\r\n"line\nbreak"\r\n`,
    );
  });

  it('neutralizes text that a spreadsheet would run as a formula', () => {
    const csv = buildCsv(['a'], [['=SUM(1)'], ['+1'], ['-1'], ['@cmd'], ['\tx'], ['\rx']]);

    expect(csv.split('\r\n').slice(1, 7)).toEqual(["'=SUM(1)", "'+1", "'-1", "'@cmd", "'\tx", "\"'\rx\""]);
  });

  it('keeps numbers as numbers, including negatives', () => {
    expect(buildCsv(['a'], [[-1500], [0]])).toBe(`${BOM}a\r\n-1500\r\n0\r\n`);
  });

  it('writes an empty cell for missing values', () => {
    expect(buildCsv(['a', 'b'], [[null, '']])).toBe(`${BOM}a,b\r\n,\r\n`);
  });
});
