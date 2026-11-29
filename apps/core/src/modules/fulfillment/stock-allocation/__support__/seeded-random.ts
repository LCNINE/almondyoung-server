/**
 * 씨앗 하나로 같은 수열을 내는 난수 — 성질 검사(`allocate.properties.spec.ts`)와 무작위 시나리오 검사가 함께 쓴다.
 * 실패 메시지의 씨앗으로 같은 입력·같은 걸음을 다시 만들 수 있어야 하므로 `Math.random` 을 쓰지 않는다.
 */

/** mulberry32 — 씨앗 하나로 같은 수열을 낸다. */
export function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** [min, max] 의 정수 하나 */
export function intBetween(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

/** 하나를 고른다. 비어 있으면 undefined */
export function pickOne<T>(items: readonly T[], random: () => number): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.floor(random() * items.length)];
}

/** 하나를 고른다. 비어 있으면 던진다 — 비어 있을 수 없는 목록에 쓴다 */
export function pickAny<T>(items: readonly T[], random: () => number): T {
  const picked = pickOne(items, random);
  if (picked === undefined) throw new Error('빈 목록에서 고를 수 없다');
  return picked;
}

/** 섞은 사본 (Fisher–Yates) */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}
