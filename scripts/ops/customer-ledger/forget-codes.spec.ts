import { mergeForgetRows, seoulToday, toForgetCsv } from './forget-codes';

describe('seoulToday', () => {
  it('한국 날짜로 읽는다 — UTC 15시부터는 다음 날이다', () => {
    expect(seoulToday(new Date('2026-12-21T15:30:00Z'))).toBe('2026-12-22');
    expect(seoulToday(new Date('2026-12-21T14:59:59Z'))).toBe('2026-12-21');
  });
});

describe('mergeForgetRows', () => {
  it('코드 하나에 한 줄, 둘 다에 있으면 member-deleted 를 남기고 코드순으로 낸다', () => {
    expect(
      mergeForgetRows(
        [{ customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2026-12-01', reason: 'member-deleted' }],
        [
          { customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2020-01-05', reason: 'five-years' },
          { customerCode: 'C-AAAAAAAAAAAA', forgetOn: '2021-03-02', reason: 'five-years' },
        ],
      ),
    ).toEqual([
      { customerCode: 'C-AAAAAAAAAAAA', forgetOn: '2021-03-02', reason: 'five-years' },
      { customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2026-12-01', reason: 'member-deleted' },
    ]);
  });
});

describe('toForgetCsv', () => {
  it('줄이 없어도 머리글은 낸다', () => {
    expect(toForgetCsv([])).toBe('customer_code,forget_on,reason\n');
  });

  it('한 줄에 코드·날짜·사유, 줄 끝은 \\n', () => {
    expect(
      toForgetCsv([
        { customerCode: 'C-AAAAAAAAAAAA', forgetOn: '2021-03-02', reason: 'five-years' },
        { customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2026-12-01', reason: 'member-deleted' },
      ]),
    ).toBe('customer_code,forget_on,reason\nC-AAAAAAAAAAAA,2021-03-02,five-years\nC-BBBBBBBBBBBB,2026-12-01,member-deleted\n');
  });
});
