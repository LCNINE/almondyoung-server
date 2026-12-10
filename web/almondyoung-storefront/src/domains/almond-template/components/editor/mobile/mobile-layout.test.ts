import { expect, it } from "vitest"
import {
  COMPACT_QUERY,
  isCompactLayout,
} from "../../../hooks/use-compact-layout"
import type { Layer } from "../../../lib/document"
import {
  editActionFor,
  keyboardInset,
  mobileLayout,
  selectionActions,
} from "./mobile-layout"

it("고객 모드에서 좁을 때만 모바일 배치다", () => {
  expect(isCompactLayout(true, "customer")).toBe(true)
  expect(isCompactLayout(true, "designer")).toBe(false)
  expect(isCompactLayout(false, "customer")).toBe(false)
})

it("폰을 가로로 눕혀도 폰 배치이고 높이가 큰 태블릿은 PC 배치다", () => {
  const queries = COMPACT_QUERY.split(",").map((query) => query.trim())

  expect(queries).toEqual([
    "(max-width: 767.98px)",
    "(pointer: coarse) and (max-height: 500px)",
  ])
})

it("요소를 고르면 시트를 닫고 아래 줄을 고른 요소 줄로 바꾼다", () => {
  expect(
    mobileLayout({ panelOpen: true, tool: "text", hasSelection: true })
  ).toEqual({ sheet: false, bar: "selection" })
})

it("레이어 시트에서 고르면 시트를 그대로 둔다", () => {
  expect(
    mobileLayout({ panelOpen: true, tool: "layers", hasSelection: true })
  ).toEqual({ sheet: true, bar: "selection" })
})

it("고른 것이 없으면 패널이 열린 만큼 시트를 연다", () => {
  expect(
    mobileLayout({ panelOpen: false, tool: "image", hasSelection: false })
  ).toEqual({ sheet: false, bar: "tools" })
  expect(
    mobileLayout({ panelOpen: true, tool: "image", hasSelection: false })
  ).toEqual({ sheet: true, bar: "tools" })
})

const base = {
  id: "a",
  name: "a",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  fill: "#000",
}
const text = { ...base, type: "text" } as Layer
const image = { ...base, type: "image" } as Layer

it("글자를 고르면 8개 동작이 다 나온다", () => {
  expect(selectionActions(text, 1, "customer")).toEqual([
    "done",
    "edit",
    "font",
    "size",
    "color",
    "copy",
    "forward",
    "delete",
  ])
})

it("사진은 글꼴과 색이 없고 수정은 자르기다", () => {
  expect(selectionActions(image, 1, "customer")).toEqual([
    "done",
    "edit",
    "size",
    "copy",
    "forward",
    "delete",
  ])
  expect(editActionFor(image)).toBe("crop")
})

it("고객이 못 바꾸게 막은 요소는 완료만 있다", () => {
  expect(selectionActions({ ...text, editable: false }, 1, "customer")).toEqual(
    ["done"]
  )
})

it("잠긴 요소는 완료와 잠금 풀기가 있다", () => {
  expect(selectionActions({ ...text, locked: true }, 1, "customer")).toEqual([
    "done",
    "unlock",
  ])
  expect(
    selectionActions({ ...text, locked: true, editable: false }, 1, "customer")
  ).toEqual(["done"])
})

it("여러 개를 고르면 완료, 복사, 앞으로, 삭제만 있다", () => {
  expect(selectionActions(undefined, 3, "customer")).toEqual([
    "done",
    "copy",
    "forward",
    "delete",
  ])
})

it("틀은 사진 고르기, 도형은 문구 수정이다", () => {
  expect(editActionFor({ ...base, type: "frame" } as Layer)).toBe("photo")
  expect(editActionFor({ ...base, type: "rect" } as Layer)).toBe("text")
  expect(editActionFor({ ...base, type: "line" } as Layer)).toBeNull()
})

it("키보드가 올라온 만큼 시트를 올린다", () => {
  expect(keyboardInset(844, { height: 500, offsetTop: 0 })).toBe(344)
  expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0)
})

it("묶음의 모든 요소가 보호되면 완료만 있고 하나라도 풀려 있으면 그대로다", () => {
  const locked = { ...text, locked: true }
  const fixed = { ...text, editable: false }

  expect(selectionActions(undefined, 2, "customer", [locked, fixed])).toEqual([
    "done",
  ])
  expect(selectionActions(undefined, 2, "customer", [locked, text])).toEqual([
    "done",
    "copy",
    "forward",
    "delete",
  ])
  expect(selectionActions(undefined, 2, "designer", [locked, fixed])).toEqual([
    "done",
    "copy",
    "forward",
    "delete",
  ])
})
