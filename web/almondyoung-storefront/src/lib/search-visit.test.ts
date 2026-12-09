import { describe, expect, it } from "vitest"
import {
  isCrawlerUserAgent,
  resolveSearchVisit,
  shouldRollSearchVisit,
} from "./search-visit"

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

describe("shouldRollSearchVisit", () => {
  it("페이지를 받는 GET 에서는 쿠키를 굴린다", () => {
    expect(shouldRollSearchVisit("GET", null)).toBe(true)
    expect(shouldRollSearchVisit("get", undefined)).toBe(true)
  })
  it("서버 액션(POST)에는 쿠키를 싣지 않는다 — 실으면 페이지가 다시 그려진다", () => {
    expect(shouldRollSearchVisit("POST", "40a1b2c3")).toBe(false)
    expect(shouldRollSearchVisit("POST", null)).toBe(false)
  })
  it("next-action 헤더가 있으면 메서드와 무관하게 싣지 않는다", () => {
    expect(shouldRollSearchVisit("GET", "40a1b2c3")).toBe(false)
  })
})
