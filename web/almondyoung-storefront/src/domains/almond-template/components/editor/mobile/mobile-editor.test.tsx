// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { newDesign } from "../../../lib/document"
import { AlmondTemplateEditor } from "../index"

const state = vi.hoisted(() => ({
  compact: false,
  loadFailed: false,
  save: vi.fn(),
  openLoad: vi.fn(),
}))

vi.mock("../../../hooks/use-auth-retry", () => ({ useAuthRetry: () => ({}) }))
vi.mock("../../../hooks/use-template-storage", () => ({
  useTemplateStorage: () => ({
    loadFailed: state.loadFailed,
    save: state.save,
    openLoad: state.openLoad,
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
vi.mock("../canvas", () => ({ Canvas: () => <div data-testid="canvas" /> }))
vi.mock("../tool-panel", () => ({
  ToolPanel: () => <div data-testid="tool-panel" />,
  ToolMenu: () => {
    const [value, setValue] = useState("")

    return (
      <input
        data-testid="menu-input"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    )
  },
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
  state.loadFailed = false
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

it("닫았다 다시 열어도 시트 안 입력이 남고 닫힌 시트는 inert 다", async () => {
  await mount(true)
  const upload = q(
    '[data-testid="mobile-tool-bar"] button[aria-label="업로드"]'
  )
  const sheet = () => q('[data-testid="mobile-sheet"]')
  expect(sheet()?.hasAttribute("inert")).toBe(true)

  await act(async () => upload?.click())
  expect(sheet()?.hasAttribute("inert")).toBe(false)

  const input = q('[data-testid="menu-input"]') as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set
  await act(async () => {
    setter?.call(input, "abc")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })

  await act(async () => upload?.click())
  expect(sheet()?.hasAttribute("inert")).toBe(true)

  await act(async () => upload?.click())
  expect((q('[data-testid="menu-input"]') as HTMLInputElement).value).toBe(
    "abc"
  )
})

it("불러오기에 실패하면 안내가 헤더 아래 도구 줄까지 덮는다", async () => {
  state.loadFailed = true
  state.compact = true
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={newDesign("mini")} />)
  )
  const cover = q('[role="alert"]')

  expect(cover).not.toBeNull()
  expect(
    cover?.parentElement?.contains(q('[data-testid="mobile-tool-bar"]'))
  ).toBe(true)
  expect(
    cover?.parentElement?.contains(q('[data-testid="mobile-sheet"]'))
  ).toBe(true)
  expect(
    cover?.parentElement?.contains(q('[data-testid="mobile-header"]'))
  ).toBe(false)
})

it("더보기를 누르면 시트가 열리고 도구를 고르면 닫힌다", async () => {
  await mount(true)
  const sheet = () => q('[data-testid="more-sheet"]')?.closest("section")
  expect(sheet()?.hidden).toBe(true)
  expect(sheet()?.hasAttribute("inert")).toBe(true)

  await act(async () => q('button[aria-label="more"]')?.click())
  expect(sheet()?.hidden).toBe(false)
  expect(sheet()?.hasAttribute("inert")).toBe(false)
  expect(sheet()?.textContent).toContain("save")
  expect(sheet()?.textContent).toContain("help")

  await act(async () =>
    q('[data-testid="mobile-tool-bar"] button[aria-label="업로드"]')?.click()
  )
  expect(sheet()?.hidden).toBe(true)
})

it("저장과 불러오기를 누르면 동작하고 시트가 닫힌다", async () => {
  await mount(true)
  const sheet = () => q('[data-testid="more-sheet"]')?.closest("section")
  const row = (text: string) =>
    Array.from(
      host.querySelectorAll<HTMLElement>('[data-testid="more-sheet"] button')
    ).find((b) => b.textContent === text)

  await act(async () => q('button[aria-label="more"]')?.click())
  await act(async () => row("save")?.click())
  expect(state.save).toHaveBeenCalledTimes(1)
  expect(sheet()?.hidden).toBe(true)

  await act(async () => q('button[aria-label="more"]')?.click())
  await act(async () => row("load")?.click())
  expect(state.openLoad).toHaveBeenCalledTimes(1)
  expect(sheet()?.hidden).toBe(true)
})

it("뒷면이 있는 상품은 알약에서 면을 바꾼다", async () => {
  state.compact = true
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={newDesign("card")} />)
  )
  const back = Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid="status-pill"] button')
  ).find((b) => b.textContent === "back")
  await act(async () => back?.click())

  expect(back?.getAttribute("aria-pressed")).toBe("true")
})

it("PC 폭에는 알약이 없다", async () => {
  await mount(false)

  expect(q('[data-testid="status-pill"]')).toBeNull()
})
