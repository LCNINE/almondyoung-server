// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { newDesign } from "../../../lib/document"
import { AlmondTemplateEditor } from "../index"

const state = vi.hoisted(() => ({ compact: false }))

vi.mock("../../../hooks/use-auth-retry", () => ({ useAuthRetry: () => ({}) }))
vi.mock("../../../hooks/use-template-storage", () => ({
  useTemplateStorage: () => ({
    loadFailed: false,
    save: vi.fn(),
    openLoad: vi.fn(),
  }),
}))
vi.mock("../../../hooks/use-design-order", () => ({
  useDesignOrder: () => ({}),
}))
vi.mock("server-only", () => ({}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("../../../hooks/use-compact-layout", () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock("@/lib/api/ugc/almond-fonts", () => ({
  listAlmondFonts: () => Promise.resolve([]),
}))

const observed: Element[] = []
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(element: Element) {
        observed.push(element)
      }
      disconnect() {}
    }
  )
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  observed.length = 0
  vi.unstubAllGlobals()
})

it("PC 에서 폰 배치로 바뀌면 새 캔버스 영역을 다시 잰다", async () => {
  const render = () =>
    act(async () =>
      root.render(<AlmondTemplateEditor initialDesign={newDesign("mini")} />)
    )
  state.compact = false
  await render()
  state.compact = true
  await render()

  const area = host.querySelector(".touch-none.overflow-auto")
  const last = observed[observed.length - 1]

  expect(area).not.toBeNull()
  expect(last).toBe(area)
  expect(last.isConnected).toBe(true)
})
