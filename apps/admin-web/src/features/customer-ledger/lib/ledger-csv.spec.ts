import { ledgerListCsv, ledgerListFileName } from './ledger-csv';

const lines = (csv: string) => csv.replace(/^\uFEFF/, '').split('\r\n');

describe('ledgerListCsv', () => {
  it('첫 칸 머리글은 고객 키, 나머지는 서버가 준 이름이고 값은 그대로다', () => {
    const csv = ledgerListCsv({
      columns: ['customer_key', '누적'],
      rows: [['C-AAAAAAAAAAAA', 1200000]],
    });
    expect(lines(csv)).toEqual(['고객 키,누적', 'C-AAAAAAAAAAAA,1200000', '']);
  });

  it('없는 값은 빈 칸이고, 줄이 없으면 머리글만이다', () => {
    expect(
      lines(
        ledgerListCsv({
          columns: ['customer_key', '간격'],
          rows: [['u:1', null]],
        })
      )[1]
    ).toBe('u:1,');
    expect(
      lines(ledgerListCsv({ columns: ['customer_key'], rows: [] }))
    ).toEqual(['고객 키', '']);
  });
});

describe('ledgerListFileName', () => {
  it('파일 이름에 답의 날짜를 붙인다', () => {
    expect(ledgerListFileName('2026-12-20')).toBe('고객명단-20261220.csv');
  });
});
