export type HeatLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const LEVELS: readonly HeatLevel[] = [0, 1, 2, 3, 4, 5, 6];

/** 금액 → 색 농도 7단계. 큰 값 몇 개가 색을 다 가져가지 않게 상위 2% 에서 자르고 제곱근으로 나눈다. */
export function heatScale(
  amounts: readonly number[]
): (amount: number) => HeatLevel {
  const sorted = [...amounts].sort((a, b) => a - b);
  // 내림이라 칸이 적어도 가장 큰 값 하나는 잘린다.
  const cap = sorted[Math.floor((sorted.length - 1) * 0.98)] ?? 0;
  return (amount) => {
    if (cap <= 0 || amount <= 0) return 0;
    const level = Math.floor(Math.sqrt(amount / cap) * LEVELS.length);
    return LEVELS[Math.min(level, LEVELS.length - 1)];
  };
}
