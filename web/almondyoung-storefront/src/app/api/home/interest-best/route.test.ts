import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const getBestProductsByCategory = vi.hoisted(() => vi.fn())

vi.mock("@/domains/home/actions", () => ({ getBestProductsByCategory }))
vi.mock("@/lib/api/medusa/regions", () => ({
  getRegion: vi.fn(async () => ({ id: "reg_kr" })),
}))

import { GET } from "./route"

const get = (query: string) =>
  GET(new NextRequest(`http://localhost/api/home/interest-best?${query}`))

describe("GET /api/home/interest-best", () => {
  beforeEach(() => {
    getBestProductsByCategory.mockReset()
  })

  it("고른 분야 하나의 베스트만 조회하고 캐시하지 않는다", async () => {
    getBestProductsByCategory.mockResolvedValue([{ id: "p1" }])

    const response = await get("key=lash-perm&countryCode=kr")

    expect(await response.json()).toEqual({ products: [{ id: "p1" }] })
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(getBestProductsByCategory).toHaveBeenCalledExactlyOnceWith({
      handle: "cafe24-cat-246",
      regionId: "reg_kr",
      limit: 10,
    })
  })

  it.each(["", "key=nomond", "key=unknown"])(
    "후보 분야가 아니면 조회하지 않고 거절한다 (%s)",
    async (query) => {
      expect((await get(query)).status).toBe(400)
      expect(getBestProductsByCategory).not.toHaveBeenCalled()
    }
  )

  it("조회가 실패하면 빈 목록이 아니라 오류로 답한다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    getBestProductsByCategory.mockRejectedValue(new Error("down"))

    expect((await get("key=nail")).status).toBe(502)
  })
})
