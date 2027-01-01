import { isCmsBusinessDay, nextCmsPaymentDate } from './cms-date.util';

describe('nextCmsPaymentDate', () => {
  it('uses Monday when Friday request is before the previous-business-day cutoff', () => {
    const fridayBeforeCutoffKst = new Date(Date.UTC(2026, 5, 12, 16, 0, 0));

    expect(nextCmsPaymentDate(fridayBeforeCutoffKst)).toBe('20260615');
  });

  it('skips Monday when Friday request is after the cutoff for Monday withdrawal', () => {
    const fridayAfterCutoffKst = new Date(Date.UTC(2026, 5, 12, 18, 0, 0));

    expect(nextCmsPaymentDate(fridayAfterCutoffKst)).toBe('20260616');
  });

  it('skips configured Korean holidays and validates the cutoff against the previous business day', () => {
    const beforeChuseokCutoffKst = new Date(Date.UTC(2026, 8, 23, 16, 0, 0));
    const afterChuseokCutoffKst = new Date(Date.UTC(2026, 8, 23, 18, 0, 0));

    expect(nextCmsPaymentDate(beforeChuseokCutoffKst)).toBe('20260928');
    expect(nextCmsPaymentDate(afterChuseokCutoffKst)).toBe('20260929');
  });

  it.each([
    ['노동절 대체공휴일', '2027-04-30T10:00', '20270504'],
    ['제헌절 대체공휴일', '2027-07-16T10:00', '20270720'],
    ['성탄절 대체공휴일', '2027-12-24T10:00', '20271228'],
  ])('does not withdraw on the %s', (_name, nowKst, expected) => {
    expect(nextCmsPaymentDate(new Date(`${nowKst}Z`))).toBe(expected);
  });

  it('counts the cutoff from the business day before a substitute holiday', () => {
    // 05-04 출금의 마감은 04-30 17시에 이미 지났고 05-05 는 어린이날이다.
    expect(nextCmsPaymentDate(new Date('2027-05-03T10:00Z'))).toBe('20270506');
  });

  it.each([
    ['설 연휴 다음 날', '2027-02-05T10:00', '20270210'],
    ['대체공휴일이 없는 현충일 다음 월요일', '2027-06-04T10:00', '20270607'],
  ])('withdraws on the %s', (_name, nowKst, expected) => {
    expect(nextCmsPaymentDate(new Date(`${nowKst}Z`))).toBe(expected);
  });
});

/**
 * 10월 1일부터는 다음 해 목록도 있어야 통과한다. 다음 해 월력요항은 보통 6월 말에 나온다.
 * 여기서 빨개지면 cms-date.util.ts 의 목록 위 주석대로 새 해를 더한다.
 * 설·추석·임시공휴일은 이 검사가 모른다. 월력요항과 눈으로 대조한다.
 */
describe('CMS holiday list coverage', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const LEAD_DAYS = 92;
  const WITH_SUBSTITUTE = ['03-01', '05-01', '05-05', '07-17', '08-15', '10-03', '10-09', '12-25'];
  const WITHOUT_SUBSTITUTE = ['01-01', '06-06'];

  function missingHolidays(year: number): string[] {
    const fixed = [...WITH_SUBSTITUTE, ...WITHOUT_SUBSTITUTE].map((day) => new Date(`${year}-${day}T00:00Z`));
    const substitutes = WITH_SUBSTITUTE.map((day) => new Date(`${year}-${day}T00:00Z`))
      .filter((date) => [0, 6].includes(date.getUTCDay()))
      .map((date) => new Date(date.getTime() + (date.getUTCDay() === 6 ? 2 : 1) * DAY_MS));

    return [...fixed, ...substitutes]
      .filter((date) => isCmsBusinessDay(date))
      .map((date) => date.toISOString().slice(0, 10));
  }

  it('has the holidays of every year a withdrawal can reach soon', () => {
    const soon = new Date(Date.now() + LEAD_DAYS * DAY_MS);

    expect(missingHolidays(soon.getUTCFullYear())).toEqual([]);
  });
});
