import { describe, expect, it } from "vitest"
import { placeDescription } from "./template-addendum"

describe("placeDescription", () => {
  it("템플릿 상품이 아니면 설명을 맨 아래에 그대로 둔다", () => {
    expect(placeDescription("본문", false)).toEqual({ hideBottom: false })
  })

  it("템플릿 상품은 설명을 시안 아래로 옮기고 맨 아래에서는 뺀다", () => {
    expect(placeDescription("  어울리는 샵  ", true)).toEqual({
      addendum: "어울리는 샵",
      hideBottom: true,
    })
  })

  it("템플릿 상품의 설명이 비었으면 아무것도 그리지 않는다", () => {
    expect(placeDescription("   ", true)).toEqual({
      addendum: undefined,
      hideBottom: true,
    })
    expect(placeDescription(null, true)).toEqual({
      addendum: undefined,
      hideBottom: true,
    })
  })
})
