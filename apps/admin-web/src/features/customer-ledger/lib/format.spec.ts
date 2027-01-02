import { formatScalar, withToday, won } from './format';

describe('won', () => {
  it.each([
    [null, '–'],
    [0, '0'],
    [9900, '9,900'],
    [12340000, '1,234만'],
    [120000000, '1.2억'],
    [100000000, '1억'],
    [-50000, '-5만'],
    [99999999, '1억'],
  ])('%p → %s', (amount, text) => {
    expect(won(amount)).toBe(text);
  });
});

describe('formatScalar', () => {
  it('수는 천 단위 쉼표와 단위를 붙인다', () => {
    expect(formatScalar(31.3, { unit: '%' })).toBe('31.3%');
    expect(formatScalar(4321, { unit: '명' })).toBe('4,321명');
    expect(formatScalar(7, {})).toBe('7');
  });

  it('돈은 줄여 쓰고 원을 붙인다', () => {
    expect(formatScalar(1500000, { money: true })).toBe('150만원');
    expect(formatScalar(9900, { money: true })).toBe('9,900원');
  });

  it('글자는 그대로, 없는 값은 줄표다', () => {
    expect(formatScalar('2026-11-03', {})).toBe('2026-11-03');
    expect(formatScalar(null, {})).toBe('–');
    expect(formatScalar(null, { money: true })).toBe('–');
    expect(formatScalar(null, { unit: '%' })).toBe('–');
  });
});

describe('withToday', () => {
  it('{today} 를 모두 날짜로 바꾼다', () => {
    expect(withToday('오늘({today}) 기준', '2026-12-20')).toBe(
      '오늘(2026-12-20) 기준'
    );
    expect(withToday('{today} 와 {today}', '2026-12-20')).toBe(
      '2026-12-20 와 2026-12-20'
    );
  });
});
