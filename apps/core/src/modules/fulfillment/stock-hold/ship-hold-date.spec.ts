import { shipHoldUntilFromDate } from './ship-hold-date';

describe('발송 보류 날짜 경계', () => {
  it('한국 날짜의 0시를 UTC 시각으로 바꾼다', () => {
    expect(shipHoldUntilFromDate('2026-12-03').toISOString()).toBe('2026-12-02T15:00:00.000Z');
  });

  it('윤일은 실제 달력에 맞춰 판정한다', () => {
    expect(shipHoldUntilFromDate('2028-02-29').toISOString()).toBe('2028-02-28T15:00:00.000Z');
    expect(() => shipHoldUntilFromDate('2027-02-29')).toThrow();
  });

  it.each(['2026-12-32', '2026/12/03', '2026-13-01'])('잘못된 날짜 %s는 거절한다', (date) => {
    expect(() => shipHoldUntilFromDate(date)).toThrow();
  });
});
