import { parseDesign, type Design } from "./document"

export const SIDE_READY = "almond-side-preview:ready"
export const SIDE_DESIGN = "almond-side-preview:design"
export const SIDE_DRAWN = "almond-side-preview:drawn"
export const SIDE_FAILED = "almond-side-preview:failed"

// 어드민이 보낸 시안만 받는다. 다른 출처나 다른 메시지면 null, 시안이 깨졌으면 "invalid"
export function readSideDesign(
  event: { origin: string; data: unknown },
  allowedOrigin: string
): Design | "invalid" | null {
  if (!allowedOrigin || event.origin !== allowedOrigin) return null

  const { data } = event
  if (typeof data !== "object" || data === null) return null
  if (!("type" in data) || data.type !== SIDE_DESIGN) return null
  if (!("design" in data)) return "invalid"

  try {
    return parseDesign(data.design)
  } catch {
    return "invalid"
  }
}
