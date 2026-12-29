export type SnowIntensity = 'low' | 'medium' | 'high';

/** 눈이 다 쌓이기까지 걸리는 시간 */
export const SNOW_FILL_SECONDS = 15;

/** 쌓인 높이를 재는 간격(px) */
export const COLUMN_WIDTH = 3;

const AMOUNT: Record<SnowIntensity, number> = { low: 1, medium: 1.5, high: 2.5 };
const EDGE_WIDTH = 14;
const MAX_SLOPE = 2.7;
const MAX_EDGE_HEIGHT = 2;

/** 좁은 모바일 헤더에서도 눈이 비어 보이지 않게 폭보다 완만하게 늘린다. */
export function flakeCount(width: number, intensity: SnowIntensity): number {
  const base = 37 + (Math.min(width, 1920) - 390) * 0.035;

  return Math.round(Math.max(20, base) * AMOUNT[intensity]);
}

function wave(x: number, seed: number): number {
  return (
    Math.sin(x * 0.047 + seed) * 0.5 +
    Math.sin(x * 0.113 + seed * 2) * 0.3 +
    Math.sin(x * 0.019 + seed * 3) * 0.2
  );
}

function edgeFalloff(x: number, width: number): number {
  const distance = 1 - Math.min(1, Math.max(0, Math.min(x, width - x) / EDGE_WIDTH));

  return Math.sqrt(1 - distance * distance);
}

/** 가파른 눈은 낮은 쪽으로 흘러내린다. */
function settle(heights: number[]): void {
  for (let pass = 0; pass < 60; pass += 1) {
    for (let i = 0; i < heights.length - 1; i += 1) {
      const slope = heights[i] - heights[i + 1];
      const excess = Math.abs(slope) - MAX_SLOPE;

      if (excess <= 0) continue;

      const moved = excess * 0.22 * Math.sign(slope);
      heights[i] -= moved;
      heights[i + 1] += moved;
    }
  }

  const last = heights.length - 1;
  heights[0] = Math.min(heights[0], MAX_EDGE_HEIGHT);
  heights[last] = Math.min(heights[last], MAX_EDGE_HEIGHT);
}

function blur(heights: number[]): number[] {
  const last = heights.length - 1;
  const at = (i: number) => heights[Math.max(0, Math.min(last, i))];

  return heights.map((height, i) => (at(i - 2) + 2 * at(i - 1) + 3 * height + 2 * at(i + 1) + at(i + 2)) / 9);
}

export type SnowPile = {
  /** 다 쌓였을 때의 높이 */
  heights: number[];
  /** 다 쌓였을 때 표면 아래로 늘어진 길이 */
  drips: number[];
  /** 자리마다 쌓이는 빠르기 */
  paces: number[];
};

export function createPile(width: number, depth: number, seed: number): SnowPile {
  const xs = Array.from({ length: Math.ceil(width / COLUMN_WIDTH) + 1 }, (_, i) => Math.min(width, i * COLUMN_WIDTH));
  const raw = xs.map((x) => depth * edgeFalloff(x, width) * (0.76 + 0.24 * wave(x + seed, seed)));
  settle(raw);

  const heights = blur(raw);
  const drips = xs.map(
    (x, i) => Math.min(1, heights[i] / 6) * edgeFalloff(x, width) * (2.3 + 2 * wave((x + seed) * 1.9, 4)),
  );

  return { heights, drips, paces: xs.map((x) => 1.3 + 0.3 * wave(x * 1.7, seed + 1)) };
}

/** 0(없음) ~ 1(다 쌓임) 진행에서 한 자리에 쌓인 비율 */
export function pileRatio(progress: number, pace: number): number {
  return Math.min(1, Math.max(0, progress) * pace);
}
