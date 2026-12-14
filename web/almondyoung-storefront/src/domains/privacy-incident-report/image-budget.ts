/** 줄인 뒤 긴 변의 최대 픽셀. 문자 캡처는 이 크기에서도 글씨가 읽힌다. */
export const MAX_EDGE = 2000
export const MAX_IMAGES = 3
/**
 * 캡처 합계 상한. 스토어프론트 서버(Lambda)가 한 요청으로 받을 수 있는 크기에 맞춘 값이고,
 * 서버(ugc-service)도 같은 값으로 거절한다.
 */
export const MAX_TOTAL_BYTES = 4 * 1024 * 1024
/** 합계가 넘으면 이 순서로 화질을 낮춰 다시 줄인다. */
export const JPEG_QUALITIES = [0.85, 0.7, 0.55] as const

export function fitWithin(
  width: number,
  height: number,
  maxEdge: number = MAX_EDGE
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

export function withinBudget(sizes: readonly number[]): boolean {
  return sizes.reduce((sum, size) => sum + size, 0) <= MAX_TOTAL_BYTES
}

export type PrepareImagesResult =
  | { ok: true; blobs: Blob[] }
  | { ok: false; reason: "unreadable" | "too_large" }

/**
 * 고른 이미지를 한도 안에 들어올 때까지 줄인다. 읽을 수 없는 이미지(브라우저가 못 여는 형식)가 하나라도 있거나
 * 가장 낮은 화질로도 합계가 넘으면 받지 않는다 — 서버에 보내 봐야 실패하므로 여기서 알려 준다.
 */
export async function prepareImages(
  files: readonly File[],
  shrink: (file: File, quality: number) => Promise<Blob | null>
): Promise<PrepareImagesResult> {
  for (const quality of JPEG_QUALITIES) {
    const blobs = await Promise.all(files.map((file) => shrink(file, quality)))
    const readable = blobs.filter((blob): blob is Blob => blob !== null)
    if (readable.length !== blobs.length) return { ok: false, reason: "unreadable" }
    if (withinBudget(readable.map((blob) => blob.size))) return { ok: true, blobs: readable }
  }
  return { ok: false, reason: "too_large" }
}
