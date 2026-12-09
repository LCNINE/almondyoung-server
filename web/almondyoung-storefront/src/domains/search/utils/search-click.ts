export type SearchClickKind = "detail" | "wish" | "cart"

export type SearchClickPayload = {
  searchId: string
  productId: string
  position: number
  section: "main" | "pinned"
  kind: SearchClickKind
}

const CLICK_URL = "/api/search/click"

export function buildSearchClick(input: {
  searchId?: string
  handle?: string | null
  index: number
  page: number
  size: number
  pinnedHandles: string[]
  kind: SearchClickKind
}): SearchClickPayload | null {
  if (!input.searchId || !input.handle) return null
  return {
    searchId: input.searchId,
    productId: input.handle,
    position: (input.page - 1) * input.size + input.index + 1,
    section: input.pinnedHandles.includes(input.handle) ? "pinned" : "main",
    kind: input.kind,
  }
}

/** 기록 실패는 화면에 영향을 주지 않는다 — 기다리지 않고 던지지 않는다. */
export function sendSearchClick(payload: SearchClickPayload | null): void {
  if (!payload) return
  try {
    const blob = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    })
    if (navigator.sendBeacon?.(CLICK_URL, blob)) return
    void fetch(CLICK_URL, {
      method: "POST",
      body: blob,
      keepalive: true,
    }).catch(() => {})
  } catch {
    // 무시
  }
}
