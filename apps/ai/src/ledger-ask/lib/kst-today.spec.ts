import { kstToday } from './kst-today';

describe('kstToday', () => {
  it('한국 날짜를 YYYY-MM-DD 로 준다 — UTC 15시부터는 한국의 다음 날이다', () => {
    expect(kstToday(new Date('2026-12-20T14:59:59Z'))).toBe('2026-12-20');
    expect(kstToday(new Date('2026-12-20T15:00:00Z'))).toBe('2026-12-21');
  });

  it('한 자리 달·날도 두 자리로 적는다', () => {
    expect(kstToday(new Date('2027-01-04T03:00:00Z'))).toBe('2027-01-04');
  });
});
