import { describe, expect, it } from "vitest"
import { isCrawlerUserAgent, resolveSearchVisit } from "./search-visit"

const VISIT = "3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90"
const fresh = () => "00000000-0000-4000-8000-000000000000"

describe("resolveSearchVisit", () => {
  it("쿠키에 UUID 가 있으면 그 값을 잇는다", () => {
    expect(resolveSearchVisit(VISIT, fresh)).toBe(VISIT)
  })
  it("대소문자가 섞인 UUID 는 소문자로 돌려준다", () => {
    expect(resolveSearchVisit(VISIT.toUpperCase(), fresh)).toBe(VISIT)
  })
  it.each([undefined, "", "abc", `${VISIT}; x=1`, "../../etc"])(
    "없거나 UUID 가 아니면 새 값: %p",
    (raw) => expect(resolveSearchVisit(raw, fresh)).toBe(fresh())
  )
})

describe("isCrawlerUserAgent", () => {
  it.each(["Mozilla/5.0 (compatible; bingbot/2.0)", "Googlebot", "Yeti spider", "BingPreview/1.0b"])(
    "크롤러: %s", (ua) => expect(isCrawlerUserAgent(ua)).toBe(true)
  )
  it.each([null, undefined, "", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"])(
    "사람: %p", (ua) => expect(isCrawlerUserAgent(ua)).toBe(false)
  )
})
