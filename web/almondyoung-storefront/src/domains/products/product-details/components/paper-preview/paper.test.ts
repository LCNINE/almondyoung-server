import { describe, expect, it } from "vitest"
import { detailTemplateOf, paperVariantOf, paperTemplateOf } from "./paper"

describe("paperVariantOf", () => {
  it.each([
    ["스노우지(무코팅) 250g", "uncoated"],
    ["스노우지(무광코팅) 250g", "matte_coated"],
    ["유광코팅", undefined],
    ["", undefined],
    [undefined, undefined],
  ])("maps %s to %s", (value, expected) => {
    expect(paperVariantOf(value)).toBe(expected)
  })
})

describe("paperTemplateOf", () => {
  const templates = [
    { id: "other", productId: "other-product", kind: "bizcard", size: "90x50" },
    { id: "poster", productId: "product", kind: "poster", size: "90x50" },
    { id: "card", productId: "product", kind: "card", size: "90x50" },
  ]

  it("finds the matching published card template, not the first template", () => {
    expect(paperTemplateOf("product", templates)?.id).toBe("card")
    expect(paperTemplateOf("other-product", templates)?.id).toBe("other")
  })

  it("hides unrelated products and unavailable template lists", () => {
    expect(paperTemplateOf("missing", templates)).toBeUndefined()
    expect(paperTemplateOf("product", null)).toBeUndefined()
    expect(paperTemplateOf("product", templates.slice(0, 2))).toBeUndefined()
  })
})

describe("paperTemplateOf", () => {
  it("명함·주의사항 카드는 명함 모델, 네일팁은 네일 모델을 쓴다", () => {
    const templates = [
      { id: "t1", productId: "p1", kind: "bizcard", size: "90x50" },
      { id: "t2", productId: "p2", kind: "nail", size: "90x90" },
      { id: "t3", productId: "p3", kind: "menu", size: "210x297" },
      { id: "t4", productId: "p4", kind: "bizcard", size: "50x90" },
    ]

    expect(paperTemplateOf("p1", templates)).toEqual({
      id: "t1",
      shape: "card",
    })
    expect(paperTemplateOf("p2", templates)).toEqual({
      id: "t2",
      shape: "nail",
    })
    expect(paperTemplateOf("p3", templates)).toEqual({
      id: "t3",
      shape: "menu",
    })
    expect(paperTemplateOf("p4", templates)).toEqual({
      id: "t4",
      shape: "card_portrait",
    })
    expect(
      paperTemplateOf("p5", [
        { id: "t5", productId: "p5", kind: "bizcard", size: "140x60" },
      ])
    ).toBeUndefined()
    expect(
      paperTemplateOf("p5", [
        { id: "t5", productId: "p5", kind: "mini", size: "150x300" },
      ])
    ).toEqual({ id: "t5", shape: "mini" })
    expect(
      paperTemplateOf("p6", [
        { id: "t6", productId: "p6", kind: "pet", size: "600x1800" },
      ])
    ).toEqual({ id: "t6", shape: "pet" })
  })
})

describe("detailTemplateOf", () => {
  it("종이 메뉴·포스터는 3D 없이 상세 본문만 붙인다", () => {
    const templates = [
      { id: "t1", productId: "p1", kind: "leaflet", size: "210x297" },
      { id: "t2", productId: "p2", kind: "bizcard", size: "90x50" },
    ]

    expect(paperTemplateOf("p1", templates)).toBeUndefined()
    expect(detailTemplateOf("p1", templates)).toEqual({
      id: "t1",
      shape: "leaflet",
    })
    expect(detailTemplateOf("p2", templates)).toEqual({
      id: "t2",
      shape: "card",
    })
    expect(detailTemplateOf("p3", templates)).toBeUndefined()
  })
})
