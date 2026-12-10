import { csOrderDateRange } from './cs-date-presets';

it('한국 달력일 기준으로 윤년과 연말 경계를 넘는다', () => {
  expect(csOrderDateRange('yesterday', '2024-03-01')).toEqual({
    startDate: '2024-02-29',
    endDate: '2024-02-29',
  });
  expect(csOrderDateRange('week', '2026-01-03')).toEqual({
    startDate: '2025-12-28',
    endDate: '2026-01-03',
  });
  expect(csOrderDateRange('month', '2026-03-01')).toEqual({
    startDate: '2026-01-31',
    endDate: '2026-03-01',
  });
});
