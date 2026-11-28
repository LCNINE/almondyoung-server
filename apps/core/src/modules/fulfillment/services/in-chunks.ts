/** 배열을 `size` 개씩 순서대로 자른다 — id 목록을 IN (…) 에 넣을 때 드라이버의 바인드 변수 상한(65,534)을 넘지 않게. */
export function inChunks<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error(`chunk size must be a positive integer: ${size}`);
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}
