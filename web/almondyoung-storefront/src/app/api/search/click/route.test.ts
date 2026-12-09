import { beforeEach, describe, expect, it, vi } from "vitest"

const apiMock = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api/api", () => ({ api: apiMock }))

import { POST } from "./route"

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36"

function req(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/search/click", {
    method: "POST",
    headers: { "user-agent": UA, ...headers },
    body,
  })
}

describe("POST /api/search/click", () => {
  beforeEach(() => {
    apiMock.mockReset()
    apiMock.mockResolvedValue(undefined)
  })

  it("정상 본문은 한 번 넘기고 204", async () => {
    const body = { searchId: "s1", productId: "p1", position: 1 }
    const res = await POST(req(JSON.stringify(body)))
    expect(res.status).toBe(204)
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledWith("search", "/search/products/clicks", {
      method: "POST",
      withAuth: false,
      timeout: 2000,
      body,
    })
  })

  it("크롤러는 넘기지 않는다", async () => {
    const res = await POST(
      req("{}", { "user-agent": "Mozilla/5.0 (compatible; bingbot/2.0)" })
    )
    expect(res.status).toBe(204)
    expect(apiMock).not.toHaveBeenCalled()
  })

  it("2KB 초과 본문은 넘기지 않는다", async () => {
    const res = await POST(req(JSON.stringify({ x: "a".repeat(3000) })))
    expect(res.status).toBe(204)
    expect(apiMock).not.toHaveBeenCalled()
  })

  it("content-length 가 2KB 초과면 본문을 읽기 전에 204", async () => {
    const r = req("{}", { "content-length": "5000" })
    const spy = vi.spyOn(r, "text")
    const res = await POST(r)
    expect(res.status).toBe(204)
    expect(spy).not.toHaveBeenCalled()
    expect(apiMock).not.toHaveBeenCalled()
  })

  it.each([["[1,2]"], ['"x"'], ["{broken"]])("객체가 아닌 본문 %s 는 넘기지 않는다", async (text) => {
    const res = await POST(req(text))
    expect(res.status).toBe(204)
    expect(apiMock).not.toHaveBeenCalled()
  })

  it("넘기기가 거절돼도 204", async () => {
    apiMock.mockRejectedValue(new Error("boom"))
    const res = await POST(req(JSON.stringify({ a: 1 })))
    expect(res.status).toBe(204)
    expect(apiMock).toHaveBeenCalledTimes(1)
  })
})
