import { beforeEach, describe, expect, it, vi } from "vitest"

const { sent } = vi.hoisted(() => ({ sent: [] as Record<string, string>[] }))

vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }))
vi.mock("../../../../lib/beautytop/session", () => ({ getSignedInMemberId: async () => "member-1" }))
vi.mock("../../../../lib/beautytop/public-query", () => ({
  fetchFromSource: async (_resource: string, params: Record<string, string>) => {
    sent.push(params)
    return { ok: true, data: { items: [] } }
  },
}))

import { GET } from "./route"

const call = (query: string) => GET(new Request(`http://x/api/beautytop/teaser?${query}`))

describe("teaser search", () => {
  beforeEach(() => {
    sent.length = 0
  })

  it("searches nationwide without an area", async () => {
    const response = await call("search=아몬드")
    expect(response.status).toBe(200)
    expect(sent).toEqual([{ search: "아몬드", page_size: "10" }])
  })

  it("narrows to an area when both parts are given", async () => {
    const response = await call(`search=아몬드&sido=${encodeURIComponent("경기")}&gugun=${encodeURIComponent("부천시")}`)
    expect(response.status).toBe(200)
    expect(sent).toEqual([{ search: "아몬드", sido: "경기", gugun: "부천시", page_size: "10" }])
  })

  it("refuses half an area", async () => {
    const response = await call(`search=아몬드&sido=${encodeURIComponent("경기")}`)
    expect(response.status).toBe(400)
    expect(sent).toEqual([])
  })
})
