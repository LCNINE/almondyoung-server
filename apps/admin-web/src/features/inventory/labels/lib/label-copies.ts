/** core 와 같은 상한(inventory-labels.batch.ts). 서버도 다시 막는다 — 여기서는 보내기 전에 이유를 보여 주려고 둔다. */
export const LABEL_MAX_COPIES = 200;
export const LABEL_MAX_TOTAL = 500;

/** 입력 칸 값을 장수로. 1~200 정수가 아니면 null. */
export function parseCopies(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= 1 && n <= LABEL_MAX_COPIES ? n : null;
}

/** 보낼 수 없으면 그 이유, 보낼 수 있으면 null. */
export function copiesProblem(values: readonly string[]): string | null {
  if (values.length === 0) return '찍을 항목이 없어요';
  const parsed = values.map(parseCopies);
  if (parsed.some((n) => n === null)) return `장수는 1~${LABEL_MAX_COPIES} 사이로 넣어 주세요`;
  const total = parsed.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  if (total > LABEL_MAX_TOTAL) return `한 번에 ${LABEL_MAX_TOTAL}장까지 찍을 수 있어요 (지금 ${total}장)`;
  return null;
}
