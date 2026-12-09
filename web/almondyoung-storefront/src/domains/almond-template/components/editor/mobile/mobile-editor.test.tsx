// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { newDesign } from "../../../lib/document"
import { AlmondTemplateEditor } from "../index"

const state = vi.hoisted(() => ({ compact: false }))

vi.mock("../../../hooks/use-auth-retry", () => ({ useAuthRetry: () => ({}) }))
vi.mock("../../../hooks/use-template-storage", () => ({
  useTemplateStorage: () => ({}),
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
vi.mock("../canvas", () => ({ Canvas: () => <div data-testid="canvas" /> }))
vi.mock("../tool-panel", () => ({
  ToolPanel: () => <div data-testid="tool-panel" />,
  ToolMenu: () => <div data-testid="tool-menu" />,
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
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
  vi.unstubAllGlobals()
})

const mount = async (compact: boolean) => {
  state.compact = compact
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={newDesign("mini")} />)
  )
}

const q = (selector: string) => host.querySelector<HTMLElement>(selector)

it("PC 폭에서는 지금 배치 그대로다", async () => {
  await mount(false)

  expect(q("header.h-\\[72px\\]")).not.toBeNull()
  expect(q('nav[aria-label="편집 도구"]')?.className).toContain("w-[78px]")
  expect(q("[data-no-drag-scroll]")?.className).toContain("h-screen")
  expect(q('[data-testid="mobile-header"]')).toBeNull()
  expect(q('[data-testid="mobile-tool-bar"]')).toBeNull()
  expect(q('[data-testid="mobile-sheet"]')).toBeNull()
  expect(q('button[aria-label="편집 도움말"]')).not.toBeNull()
})

it("고객 모바일 폭에서는 52px 헤더, 64px 도구 줄, 닫힌 시트로 시작한다", async () => {
  await mount(true)

  expect(q('[data-testid="mobile-header"]')?.className).toContain("h-[52px]")
  expect(q('[data-testid="mobile-tool-bar"]')?.className).toContain("h-16")
  expect(q("[data-no-drag-scroll]")?.className).toContain("h-dvh")
  expect(q('[data-testid="mobile-sheet"]')?.hidden).toBe(true)
  expect(q("header.h-\\[72px\\]")).toBeNull()
  expect(q('button[aria-label="편집 도움말"]')).toBeNull()
})

it("도구를 누르면 시트가 열리고 같은 도구를 다시 누르면 닫힌다", async () => {
  await mount(true)
  const upload = q(
    '[data-testid="mobile-tool-bar"] button[aria-label="업로드"]'
  )

  await act(async () => upload?.click())
  expect(q('[data-testid="mobile-sheet"]')?.hidden).toBe(false)

  await act(async () => upload?.click())
  expect(q('[data-testid="mobile-sheet"]')?.hidden).toBe(true)
})
