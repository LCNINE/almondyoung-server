import { describe, expect, it } from "vitest"
import { visitIdForSearch } from "./search-visit-param"

const VISIT = "3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90"

describe("visitIdForSearch", () => {
  it("사람 요청이면 헤더의 방문 값을 쓴다", () => {
    expect(visitIdForSearch({ isCrawler: false, headerValue: VISIT })).toBe(VISIT)
  })
  it("크롤러면 헤더에 값이 있어도 보내지 않는다", () => {
    expect(
      visitIdForSearch({ isCrawler: true, headerValue: VISIT })
    ).toBeUndefined()
  })
  it.each([null, ""])("헤더가 비었으면 보내지 않는다: %p", (headerValue) => {
    expect(visitIdForSearch({ isCrawler: false, headerValue })).toBeUndefined()
  })
})
