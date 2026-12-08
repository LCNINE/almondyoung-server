import { describe, expect, it } from "vitest"
import { splitSearchProducts } from "./split-search-products"

const p = (handle: string) => ({ handle })

describe("splitSearchProducts", () => {
  it("각 목록이 자기 id 순서를 따른다", () => {
    expect(
      splitSearchProducts([p("c"), p("a"), p("b")], ["a", "b"], ["c"])
    ).toEqual({ main: [p("a"), p("b")], similar: [p("c")] })
  })

  it("본 목록에 있는 상품은 비슷한 상품에서 뺀다", () => {
    expect(splitSearchProducts([p("a")], ["a"], ["a"]).similar).toEqual([])
  })

  it("Medusa 가 안 준 상품은 빠진다", () => {
    expect(splitSearchProducts([p("a")], ["a", "x"], ["y"])).toEqual({
      main: [p("a")],
      similar: [],
    })
  })

  it("handle 이 없는 상품은 어느 쪽에도 넣지 않는다", () => {
    expect(
      splitSearchProducts([{ handle: null }, p("a")], ["a"], [])
    ).toEqual({ main: [p("a")], similar: [] })
  })

  it("비슷한 상품이 없으면 빈 배열", () => {
    expect(splitSearchProducts([p("a")], ["a"], []).similar).toEqual([])
  })
})
