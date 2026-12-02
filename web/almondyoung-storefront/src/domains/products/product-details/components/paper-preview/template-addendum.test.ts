import { describe, expect, it } from "vitest"
import { bottomDetail, placeDescription } from "./template-addendum"

describe("placeDescription", () => {
  it("템플릿 상품이 아니면 설명을 맨 아래에 그대로 둔다", () => {
    expect(placeDescription("본문", false)).toEqual({ templateProduct: false })
  })

  it("템플릿 상품은 설명을 시안 아래로 옮긴다", () => {
    expect(placeDescription("  어울리는 샵  ", true)).toEqual({
      addendum: "어울리는 샵",
      templateProduct: true,
    })
  })

  it("템플릿 상품의 설명이 비었으면 시안 아래에 아무것도 그리지 않는다", () => {
    expect(placeDescription("   ", true)).toEqual({
      addendum: undefined,
      templateProduct: true,
    })
    expect(placeDescription(null, true)).toEqual({
      addendum: undefined,
      templateProduct: true,
    })
  })
})

describe("bottomDetail", () => {
  it("일반 상품은 마크다운, 상세 HTML, 상세 이미지 순으로 하나를 그린다", () => {
    expect(
      bottomDetail({
        templateProduct: false,
        description: "본문",
        descriptionHtml: "<p>html</p>",
      })
    ).toBe("markdown")
    expect(
      bottomDetail({
        templateProduct: false,
        description: "  ",
        descriptionHtml: "<p>html</p>",
      })
    ).toBe("html")
    expect(bottomDetail({ templateProduct: false })).toBe("images")
  })

  it("템플릿 상품은 마크다운 설명을 맨 아래에 다시 그리지 않는다", () => {
    expect(
      bottomDetail({ templateProduct: true, description: "어울리는 샵" })
    ).toBe("none")
  })

  it("템플릿 상품도 상세 HTML 이 있으면 맨 아래에 그린다", () => {
    expect(
      bottomDetail({
        templateProduct: true,
        description: "어울리는 샵",
        descriptionHtml: "<p>html</p>",
      })
    ).toBe("html")
  })

  it("템플릿 상품은 상품 사진을 상세 이미지로 다시 늘어놓지 않는다", () => {
    expect(bottomDetail({ templateProduct: true })).toBe("none")
  })
})
