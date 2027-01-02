import { describe, expect, it } from "vitest"
import { isKoreanMobile, toLocalMobile } from "./report-fields"

describe("toLocalMobile", () => {
  it("회원 정보의 +82 번호를 010 꼴로 바꾼다", () => {
    expect(toLocalMobile("+821012345678")).toBe("01012345678")
    expect(toLocalMobile("010-1234-5678")).toBe("01012345678")
  })

  it("번호가 없으면 빈 값이다", () => {
    expect(toLocalMobile(null)).toBe("")
    expect(toLocalMobile(undefined)).toBe("")
  })
})

describe("isKoreanMobile", () => {
  it("표기가 달라도 휴대폰 번호면 받는다", () => {
    expect(isKoreanMobile("010-1234-5678")).toBe(true)
    expect(isKoreanMobile("+82 10 1234 5678")).toBe(true)
    expect(isKoreanMobile("011-234-5678")).toBe(true)
  })

  it("휴대폰 번호가 아니면 받지 않는다", () => {
    expect(isKoreanMobile("02-123-4567")).toBe(false)
    expect(isKoreanMobile("0101234")).toBe(false)
    expect(isKoreanMobile("")).toBe(false)
  })
})
