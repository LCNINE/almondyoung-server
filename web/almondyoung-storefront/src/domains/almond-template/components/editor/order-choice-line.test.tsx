// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { AlmondEditor } from "../../hooks/use-almond-editor"
import { OrderChoiceLine } from "./order-choice-line"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const show = (mode: string, choice?: { optionName?: string; price?: string }) =>
  act(async () =>
    root.render(
      <OrderChoiceLine editor={{ mode, choice } as unknown as AlmondEditor} />
    )
  )

it("옵션과 가격이 있으면 한 줄로 보인다", async () => {
  await show("customer", { optionName: "90x50", price: "₩2,500" })

  expect(host.textContent).toBe("90x50 · ₩2,500")
})

it("하나만 있으면 그것만 보인다", async () => {
  await show("customer", { price: "₩2,500" })

  expect(host.textContent).toBe("₩2,500")
})

it("값이 없으면 줄이 없다", async () => {
  await show("customer")

  expect(host.querySelector("[data-testid='order-choice']")).toBeNull()
})

it("디자이너에게는 보이지 않는다", async () => {
  await show("designer", { optionName: "90x50", price: "₩2,500" })

  expect(host.querySelector("[data-testid='order-choice']")).toBeNull()
})
