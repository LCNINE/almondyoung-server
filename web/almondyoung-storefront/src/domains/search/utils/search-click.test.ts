import { afterEach, describe, expect, it, vi } from "vitest"
import { buildSearchClick, sendSearchClick } from "./search-click"

const base = { searchId: "a".repeat(32), handle: "pm_1", index: 0, page: 1, size: 20, pinnedHandles: [], kind: "detail" as const }

describe("buildSearchClick", () => {
  it("1페이지 첫 카드는 1번째다", () => {
    expect(buildSearchClick(base)).toEqual({
      searchId: base.searchId, productId: "pm_1", position: 1, section: "main", kind: "detail",
    })
  })
  it("3페이지 다섯째 카드는 45번째다", () => {
    expect(buildSearchClick({ ...base, page: 3, index: 4 })?.position).toBe(45)
  })
  it("끼워 넣은 자사 상품은 구획이 pinned 다", () => {
    expect(buildSearchClick({ ...base, pinnedHandles: ["pm_1"] })?.section).toBe("pinned")
  })
  it.each([{ searchId: undefined }, { handle: null }, { handle: "" }])("식별값이나 상품이 없으면 null: %p", (patch) => {
    expect(buildSearchClick({ ...base, ...patch })).toBeNull()
  })
})

describe("sendSearchClick", () => {
  afterEach(() => vi.unstubAllGlobals())
  const payload = buildSearchClick(base)

  it("null 이면 아무것도 보내지 않는다", () => {
    const sendBeacon = vi.fn()
    vi.stubGlobal("navigator", { sendBeacon })
    sendSearchClick(null)
    expect(sendBeacon).not.toHaveBeenCalled()
  })
  it("sendBeacon 으로 보낸다", () => {
    const sendBeacon = vi.fn().mockReturnValue(true)
    vi.stubGlobal("navigator", { sendBeacon })
    sendSearchClick(payload)
    expect(sendBeacon).toHaveBeenCalledWith("/api/search/click", expect.any(Blob))
  })
  it("sendBeacon 이 거절하면 fetch keepalive 로 보낸다", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal("navigator", { sendBeacon: () => false })
    vi.stubGlobal("fetch", fetchMock)
    sendSearchClick(payload)
    expect(fetchMock).toHaveBeenCalledWith("/api/search/click", expect.objectContaining({ method: "POST", keepalive: true }))
  })
  it("보내다 터져도 던지지 않는다", () => {
    vi.stubGlobal("navigator", { sendBeacon: () => { throw new Error("blocked") } })
    vi.stubGlobal("fetch", () => { throw new Error("offline") })
    expect(() => sendSearchClick(payload)).not.toThrow()
  })
  it("fetch 가 거절돼도 잡히지 않은 거절이 남지 않는다", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"))
    vi.stubGlobal("navigator", {})
    vi.stubGlobal("fetch", fetchMock)
    sendSearchClick(payload)
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalled()
  })
})
