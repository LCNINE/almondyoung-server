import { expect, it } from "vitest"
import { PRINT_PRODUCTS } from "./catalog"
import {
  needsTemplateList,
  templateProductOf,
  templatesOrThrow,
} from "./template-product"

it("목록을 못 받으면 고정 상품은 빈 목록, 아닌 상품은 던진다", () => {
  const [id] = Object.entries(PRINT_PRODUCTS)[0]

  expect(templatesOrThrow(id, null)).toEqual([])
  expect(() => templatesOrThrow("not-fixed", null)).toThrow(
    "almond-template-list-failed"
  )
  expect(templatesOrThrow("not-fixed", [1])).toEqual([1])
})

it("고정 상품은 PRINT_PRODUCTS 값을 그대로 돌려준다", () => {
  const [id, item] = Object.entries(PRINT_PRODUCTS)[0]

  expect(templateProductOf(id, [])).toEqual({
    productId: id,
    kind: item.kind,
    title: item.title,
  })
})

it("고정 상품이 아니면 공개 템플릿의 kind 로 판단한다", () => {
  expect(
    templateProductOf("new", [
      { productId: "other", kind: "menu", title: "다른" },
      { productId: "new", kind: "bizcard", title: "명함" },
    ])
  ).toEqual({ productId: "new", kind: "bizcard", title: "명함" })
})

it("게시한 상품은 그 시안의 크기를 함께 돌려준다", () => {
  expect(
    templateProductOf("new", [
      { productId: "new", kind: "window", title: "현수막", size: "800x800" },
    ])
  ).toEqual({
    productId: "new",
    kind: "window",
    title: "현수막",
    size: [800, 800],
  })
  expect(
    templateProductOf("new", [
      { productId: "new", kind: "window", title: "현수막", size: "x" },
    ])
  ).toEqual({ productId: "new", kind: "window", title: "현수막" })
})

it("고정 상품은 시안 크기를 싣지 않는다", () => {
  const [id] = Object.keys(PRINT_PRODUCTS)

  expect(
    templateProductOf(id, [
      { productId: id, kind: "window", title: "x", size: "800x800" },
    ])?.size
  ).toBeUndefined()
})

it("어느 쪽에도 없거나 kind 가 올바르지 않으면 undefined", () => {
  expect(templateProductOf("none", [])).toBeUndefined()
  expect(
    templateProductOf("new", [{ productId: "new", kind: "zzz", title: "x" }])
  ).toBeUndefined()
})

it("고정 상품만 템플릿 목록 조회를 건너뛴다", () => {
  expect(needsTemplateList(Object.keys(PRINT_PRODUCTS)[0])).toBe(false)
  expect(needsTemplateList("new")).toBe(true)
})
