import { expect, it } from "vitest"
import { isCompactLayout } from "../../../hooks/use-compact-layout"
import { mobileLayout } from "./mobile-layout"

it("고객 모드에서 좁을 때만 모바일 배치다", () => {
  expect(isCompactLayout(true, "customer")).toBe(true)
  expect(isCompactLayout(true, "designer")).toBe(false)
  expect(isCompactLayout(false, "customer")).toBe(false)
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
