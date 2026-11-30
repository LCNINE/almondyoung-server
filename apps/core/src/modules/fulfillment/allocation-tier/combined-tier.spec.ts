import { combinedTierOf } from './combined-tier';

describe('combinedTierOf', () => {
  it('모두 같은 순위면 그 값이다', () => {
    expect(combinedTierOf(['hold', 'hold'])).toBe('hold');
    expect(combinedTierOf(['normal'])).toBe('normal');
  });

  it('하나라도 다르면 mixed 다', () => {
    expect(combinedTierOf(['priority', 'normal', 'priority'])).toBe('mixed');
  });

  it('항목이 없으면 null 이다', () => {
    expect(combinedTierOf([])).toBeNull();
  });
});
