/**
 * 입력 칸 값을 장수로. 양의 정수가 아니면 null.
 * 장수 상한(한 줄·한 번)은 core 가 판정한다(inventory-labels.batch.ts) — 넘으면 core 의 400 문구를 그대로 보인다.
 */
export function parseCopies(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

/** 보낼 수 없으면 그 이유, 보낼 수 있으면 null. 입력 형식만 본다. */
export function copiesProblem(values: readonly string[]): string | null {
  if (values.length === 0) return '찍을 항목이 없어요';
  if (values.some((v) => parseCopies(v) === null)) return '장수는 1 이상의 정수로 넣어 주세요';
  return null;
}
