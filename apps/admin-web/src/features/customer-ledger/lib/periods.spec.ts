import { gridRange, periodTitle, periodsBetween, yearTicks } from './periods';

describe('periodsBetween', () => {
  const keys = (first: string, last: string, zoom: 'y' | 'q' | 'm') =>
    periodsBetween(first, last, zoom).map((p) => p.key);

  it('월은 해를 넘어 빠짐없이 잇는다', () => {
    expect(keys('2025-11-15', '2026-02-03', 'm')).toEqual([
      '2025-11-01',
      '2025-12-01',
      '2026-01-01',
      '2026-02-01',
    ]);
  });

  it('해의 첫 칸을 표시한다', () => {
    const periods = periodsBetween('2025-11-15', '2026-02-03', 'm');
    expect(periods[2]).toEqual({
      key: '2026-01-01',
      year: 2026,
      label: '1',
      startsYear: true,
    });
    expect(periods[1].startsYear).toBe(false);
  });

  it('축의 첫 칸은 1월이 아니어도 해의 첫 칸이다 — 안 그러면 첫 해가 이름을 못 얻는다', () => {
    expect(periodsBetween('2025-11-15', '2026-02-03', 'm')[0].startsYear).toBe(
      true
    );
  });

  it('분기는 Q4 에서 다음 해 Q1 로 넘어간다', () => {
    const periods = periodsBetween('2025-11-15', '2026-02-03', 'q');
    expect(periods.map((p) => p.label)).toEqual(['Q4', 'Q1']);
    expect(periods.map((p) => p.key)).toEqual(['2025-10-01', '2026-01-01']);
  });

  it('연은 해마다 한 칸이다', () => {
    const periods = periodsBetween('2025-11-15', '2026-02-03', 'y');
    expect(periods.map((p) => p.key)).toEqual(['2025-01-01', '2026-01-01']);
    expect(periods.map((p) => p.label)).toEqual(['2025', '2026']);
  });

  it('같은 달이면 한 칸이다', () => {
    expect(keys('2026-03-01', '2026-03-31', 'm')).toEqual(['2026-03-01']);
  });

  it('끝이 처음보다 앞이면 빈 축이다', () => {
    expect(keys('2026-03-01', '2026-02-28', 'm')).toEqual([]);
  });
});

describe('gridRange', () => {
  it('추이도 칸도 없으면 축이 없다', () => {
    expect(gridRange({ trend: [], cells: [], today: '2026-12-20' })).toBeNull();
  });

  it('가장 이른 기간부터 오늘까지다', () => {
    expect(
      gridRange({ trend: [['2024-05-01', 3]], cells: [], today: '2026-12-20' })
    ).toEqual({ first: '2024-05-01', last: '2026-12-20' });
  });

  it('추이보다 이른 칸이 있으면 거기서 시작한다 — 칸은 정렬돼 있지 않다', () => {
    expect(
      gridRange({
        trend: [['2024-05-01', 3]],
        cells: [
          ['C-A', '2025-01-01', 10],
          ['C-B', '2023-02-01', 20],
        ],
        today: '2026-12-20',
      })
    ).toEqual({ first: '2023-02-01', last: '2026-12-20' });
  });
});

describe('periodTitle', () => {
  it('기간 시작일을 사람이 읽는 이름으로 바꾼다', () => {
    expect(periodTitle('2026-03-01', 'm')).toBe('2026년 3월');
    expect(periodTitle('2026-10-01', 'q')).toBe('2026년 4분기');
    expect(periodTitle('2026-01-01', 'y')).toBe('2026년');
  });
});

describe('yearTicks', () => {
  const ticks = (first: string, last: string, zoom: 'y' | 'q' | 'm') =>
    yearTicks(periodsBetween(first, last, zoom));

  it('해가 시작하는 칸에만 눈금을 둔다 — 달마다 두면 좁을 때 해 이름이 건너뛰어진다', () => {
    expect(ticks('2024-03-01', '2026-02-01', 'm')).toEqual([
      '2024-03-01',
      '2025-01-01',
      '2026-01-01',
    ]);
  });

  it('첫 칸이 다음 해에 바짝 붙으면 첫 칸의 눈금을 뺀다 — 글자가 겹친다', () => {
    expect(ticks('2021-12-01', '2023-01-01', 'm')).toEqual([
      '2022-01-01',
      '2023-01-01',
    ]);
  });

  it('한 해뿐이면 첫 칸이 눈금이다', () => {
    expect(ticks('2026-11-01', '2026-12-01', 'm')).toEqual(['2026-11-01']);
  });

  it('연 단위는 해마다 눈금이다', () => {
    expect(ticks('2024-03-01', '2026-02-01', 'y')).toEqual([
      '2024-01-01',
      '2025-01-01',
      '2026-01-01',
    ]);
  });
});
