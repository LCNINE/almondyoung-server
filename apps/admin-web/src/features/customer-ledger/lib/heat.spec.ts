import { heatScale } from './heat';

describe('heatScale', () => {
  it('하나만 유난히 커도 나머지가 가장 옅은 단계로 뭉개지지 않는다', () => {
    const scale = heatScale([...Array<number>(99).fill(10000), 100000000]);
    expect(scale(10000)).toBeGreaterThan(0);
    expect(scale(100000000)).toBe(6);
  });

  it('칸이 열 개 남짓이어도 하나만 유난히 크면 나머지가 뭉개지지 않는다 — 묶음을 고르면 격자가 작다', () => {
    const scale = heatScale([...Array<number>(10).fill(10000), 100000000]);
    expect(scale(10000)).toBeGreaterThan(0);
    expect(scale(100000000)).toBe(6);
  });

  it('금액이 클수록 단계가 높거나 같고, 가장 큰 값은 6단계다', () => {
    const amounts = [100, 2500, 10000, 40000, 50000];
    const levels = amounts.map(heatScale(amounts));
    expect(levels).toEqual([0, 1, 3, 6, 6]);
  });

  it('칸이 없으면 늘 0단계다', () => {
    expect(heatScale([])(5)).toBe(0);
  });

  it('0 이나 음수는 0단계다', () => {
    expect(heatScale([100, 200])(-50)).toBe(0);
    expect(heatScale([0, 0])(0)).toBe(0);
  });
});
