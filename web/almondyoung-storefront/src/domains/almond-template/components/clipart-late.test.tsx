// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { newDesign } from "../lib/document"
import { makeLayer } from "../lib/layer"
import { clipartData } from "../lib/clipart-store"
import { LayerGraphic } from "./graphic"

it("화면의 시안은 클립아트가 도착하면 스스로 다시 그린다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const layer = {
    ...makeLayer("clipart", newDesign("card")),
    id: "art",
    clipartId: "cat",
  }
  const host = document.createElement("div")
  const root = createRoot(host)
  expect(clipartData()).toBeUndefined()

  act(() =>
    root.render(
      <svg>
        <LayerGraphic layer={layer} />
      </svg>
    )
  )
  expect(host.querySelector("image")).toBeNull()

  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector("image")?.getAttribute("href")).toMatch(
      /^data:image\/svg\+xml/
    )
  })
  act(() => root.unmount())
})
