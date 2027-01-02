import { describe, expect, it } from "vitest"
import { showsMainLabel, withMainLabel } from "./main-item-label"

const item = { label: "기본" } as never
const product = { title: "아몬드 상품" }

describe("main item label", () => {
  it("hides the name for a single-variant product without add-ons", () => {
    expect(showsMainLabel(true, false)).toBe(false)
  })

  it("shows the name once an add-on is selected", () => {
    expect(showsMainLabel(true, true)).toBe(true)
  })

  it("always shows the name for multi-variant products", () => {
    expect(showsMainLabel(false, false)).toBe(true)
  })

  it("uses the product title for a single-variant product with add-ons", () => {
    expect(withMainLabel(item, product, true, true).label).toBe("아몬드 상품")
  })

  it("keeps the variant label for multi-variant products or without add-ons", () => {
    expect(withMainLabel(item, product, false, true)).toBe(item)
    expect(withMainLabel(item, product, true, false)).toBe(item)
  })
})
