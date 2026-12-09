// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { newDesign } from "../../../lib/document"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { AlmondTemplateEditor } from "../index"
import { LayersPanel } from "../panels/layers-panel"
import { DrawToolbar } from "../pen-overlay"

const state = vi.hoisted(() => ({
  compact: false,
  loadFailed: false,
  save: vi.fn(),
  openLoad: vi.fn(),
  editor: null as null | AlmondEditor,
}))

vi.mock("../../../hooks/use-auth-retry", () => ({
  AUTH_CHANNEL: "almond-template-auth",
  useAuthRetry: () => ({}),
}))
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
  useCompactLayout: (mode: string) => state.compact && mode === "customer",
}))
vi.mock("@/lib/api/ugc/almond-fonts", () => ({
  listAlmondFonts: () => Promise.resolve([]),
}))
vi.mock("../canvas", () => ({
  Canvas: ({ editor }: { editor: AlmondEditor }) => {
    state.editor = editor

    return <div data-testid="canvas" />
  },
}))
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

it("폰 배치였다가 넓어지면 PC 도구 패널이 폰 배치 전 상태로 돌아온다", async () => {
  await mount(false)
  expect(state.editor?.panelOpen).toBe(true)

  await mount(true)
  expect(state.editor?.panelOpen).toBe(false)

  await mount(false)
  expect(state.editor?.panelOpen).toBe(true)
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

it("시트 안 입력칸은 아이폰이 확대하지 않게 16px 글자다", async () => {
  await mount(true)
  const sheets = host.querySelectorAll<HTMLElement>(
    '[data-testid="mobile-sheet"]'
  )

  expect(sheets.length).toBeGreaterThan(0)
  sheets.forEach((sheet) => {
    expect(sheet.className).toContain("[&_input]:text-base")
    expect(sheet.className).toContain("[&_textarea]:text-base")
  })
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

it("시트가 열리면 시트 제목으로 초점이 가고 닫으면 누른 버튼으로 돌아온다", async () => {
  await mount(true)
  const upload = q(
    '[data-testid="mobile-tool-bar"] button[aria-label="업로드"]'
  )!
  upload.focus()

  await act(async () => upload.click())
  const sheet = q('[data-testid="mobile-sheet"]')!
  expect(sheet.contains(document.activeElement)).toBe(true)
  expect(document.activeElement?.tagName).toBe("H2")

  await act(async () =>
    sheet.querySelector<HTMLElement>('button[aria-label="sheetClose"]')?.click()
  )
  expect(document.activeElement).toBe(upload)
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

it("폰의 알약 버튼과 다시 불러오기 버튼은 손가락 크기 44px 이상이다", async () => {
  state.loadFailed = true
  state.compact = true
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={newDesign("card")} />)
  )
  await act(async () => state.editor?.setZoom(2))

  host
    .querySelectorAll<HTMLElement>('[data-testid="status-pill"] button')
    .forEach((b) => expect(b.className).toContain("h-11"))
  expect(q('[role="alert"] button')?.className).toContain("min-h-11")
})

it("PC 다시 불러오기 버튼은 그대로다", async () => {
  state.loadFailed = true
  state.compact = false
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={newDesign("mini")} />)
  )

  expect(q('[role="alert"] button')?.className).not.toContain("min-h-11")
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

const helpAside = () => q('aside[aria-label="편집 도움말"]')

it("모바일 도움말은 단축키 탭이 없고 터치 안내가 있다", async () => {
  await mount(true)
  await act(async () => state.editor?.setHelpOpen(true))

  expect(helpAside()?.textContent).not.toContain("단축키")
  expect(helpAside()?.textContent).toContain("mobile.touchHelp.title")
})

it("모바일에서 단축키 탭이 저장돼 있어도 편집기능으로 본다", async () => {
  await mount(true)
  await act(async () => {
    state.editor?.setHelpTab("shortcuts")
    state.editor?.setHelpOpen(true)
  })

  expect(helpAside()?.textContent).toContain("mobile.touchHelp.title")
})

it("모바일 도움말은 시트나 미리보기가 열리면 닫힌다", async () => {
  await mount(true)
  await act(async () => state.editor?.setHelpOpen(true))
  await act(async () =>
    q('[data-testid="mobile-tool-bar"] button[aria-label="업로드"]')?.click()
  )
  expect(helpAside()).toBeNull()

  await act(async () => state.editor?.setHelpOpen(true))
  await act(async () => state.editor?.setPreview(true))
  expect(state.editor?.helpOpen).toBe(false)
})

it("더보기에서 도움말을 누르면 도움말이 남아 있다", async () => {
  await mount(true)
  await act(async () => q('button[aria-label="more"]')?.click())
  const help = Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid="more-sheet"] button')
  ).find((b) => b.textContent === "help")
  await act(async () => help?.click())

  expect(helpAside()).not.toBeNull()
})

it("PC 도움말은 단축키 탭이 그대로다", async () => {
  await mount(false)
  await act(async () => state.editor?.setHelpOpen(true))

  expect(helpAside()?.textContent).toContain("단축키")
  expect(helpAside()?.textContent).not.toContain("mobile.touchHelp.title")
})

it("PC 폭에는 알약이 없다", async () => {
  await mount(false)

  expect(q('[data-testid="status-pill"]')).toBeNull()
})

const withText = async () => {
  state.compact = true
  const design = newDesign("mini")
  design.front = [
    {
      id: "t1",
      type: "text",
      name: "t",
      x: 1,
      y: 1,
      width: 20,
      height: 8,
      fill: "#000000",
      text: "hello",
      fontSize: 4,
    },
  ]
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={design} />)
  )
  await act(async () => state.editor?.setSelectedId("t1"))
}
const button = (label: string) =>
  q(`[data-testid="selection-bar"] button[aria-label="${label}"]`)

it("요소를 고르면 도구 줄 대신 고른 요소 줄이 나온다", async () => {
  await withText()

  expect(q('[data-testid="selection-bar"]')).not.toBeNull()
  expect(q('[data-testid="mobile-tool-bar"]')).toBeNull()
})

it("수정을 누르면 문구 시트가 뜨고 적용하면 글자가 바뀐다", async () => {
  await withText()
  await act(async () => button("selection.edit")?.click())
  const area = q(
    'textarea[aria-label="textSheet.label"]'
  ) as HTMLTextAreaElement
  expect(area.value).toBe("hello")

  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set
  await act(async () => {
    setter?.call(area, "bye")
    area.dispatchEvent(new Event("input", { bubbles: true }))
  })
  const apply = Array.from(host.querySelectorAll<HTMLElement>("button")).find(
    (b) => b.textContent === "textSheet.apply"
  )
  await act(async () => apply?.click())

  expect(state.editor?.selected?.text).toBe("bye")
})

it("되돌리기로 고른 요소가 사라지면 속성 시트도 닫히고 알약이 돌아온다", async () => {
  await withText()
  await act(async () => button("selection.color")?.click())
  const design = state.editor!.design
  await act(async () => state.editor?.change({ ...design, front: [] }))

  expect(state.editor?.propSheet).toBeNull()
  expect(q('[data-testid="status-pill"]')).not.toBeNull()
  await act(async () =>
    q('[data-testid="mobile-tool-bar"] button[aria-label="업로드"]')?.click()
  )
  expect(
    Array.from(
      host.querySelectorAll<HTMLElement>('[data-testid="mobile-sheet"]')
    ).filter((s) => !s.hidden)
  ).toHaveLength(1)
})

it("문구 시트가 열린 채 되돌리기로 글자가 바뀌면 입력칸도 따라 바뀐다", async () => {
  await withText()
  await act(async () => state.editor?.patch("t1", { text: "first" }))
  await act(async () => button("selection.edit")?.click())
  const area = () =>
    q('textarea[aria-label="textSheet.label"]') as HTMLTextAreaElement
  expect(area().value).toBe("first")

  await act(async () => state.editor?.undo())

  expect(area().value).toBe("hello")
})

it("두 손가락으로 키운 뒤 요소를 고르고 시트를 여닫아도 배율이 그대로다", async () => {
  await withText()
  await act(async () => button("selection.done")?.click())
  await act(async () => state.editor?.setZoom(2))
  const zoomed = state.editor!.zoom

  await act(async () => state.editor?.setSelectedId("t1"))
  await act(async () => button("selection.color")?.click())
  await act(async () => button("selection.done")?.click())
  await act(async () => q('button[aria-label="more"]')?.click())

  expect(state.editor?.zoom).toBe(zoomed)
})

it("글꼴 시트는 폰트 고르기를 펼친 동안만 높아지고 접으면 다른 시트 높이로 돌아온다", async () => {
  await withText()
  await act(async () => button("selection.font")?.click())
  const sheet = Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid="mobile-sheet"]')
  ).find((s) => !s.hidden)!
  const box = () =>
    sheet.querySelector<HTMLElement>("[data-tool-panel]")!.parentElement!
  const tall = "h-[min(calc(70dvh-60px),calc(100dvh-184px))]"

  expect(sheet.className).toContain("max-h-[35dvh]")
  expect(box().className).not.toContain(tall)

  await act(async () => q('button[aria-label="폰트"]')?.click())
  expect(sheet.className).not.toContain("max-h-[35dvh]")
  expect(box().className).toContain(tall)

  const back = Array.from(
    host.querySelectorAll<HTMLElement>('[aria-label="폰트 선택"] button')
  ).find((b) => b.textContent?.includes("전체 폰트"))
  await act(async () => back?.click())
  expect(sheet.className).toContain("max-h-[35dvh]")
  expect(box().className).not.toContain(tall)
})

it("글꼴 시트에서 연 폰트 고르기는 화면 하나가 통째로 스크롤되고 목록은 자기 높이를 갖는다", async () => {
  await withText()
  await act(async () => button("selection.font")?.click())
  await act(async () => q('button[aria-label="폰트"]')?.click())
  const dialog = q('[role="dialog"][aria-label="폰트 선택"]')!
  const list = q('[role="listbox"][aria-label="폰트 목록"]')!

  expect(dialog.className).toContain("overflow-y-auto")
  expect(list.className).not.toContain("overflow-y-auto")
  expect(list.className).not.toContain("flex-1")
})

it("다른 시트는 높이 35dvh 그대로다", async () => {
  await withText()
  await act(async () => button("selection.color")?.click())
  const sheet = Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid="mobile-sheet"]')
  ).find((s) => !s.hidden)!

  expect(sheet.className).toContain("max-h-[35dvh]")
})

it("완료를 누르면 선택이 풀리고 도구 줄로 돌아간다", async () => {
  await withText()
  await act(async () => button("selection.done")?.click())

  expect(q('[data-testid="selection-bar"]')).toBeNull()
  expect(q('[data-testid="mobile-tool-bar"]')).not.toBeNull()
})

const twoLayers = async (mode: "customer" | "designer") => {
  state.compact = true
  const design = newDesign("mini")
  const mk = (id: string, extra = {}) => ({
    id,
    type: "rect" as const,
    name: id,
    x: 1,
    y: 1,
    width: 5,
    height: 5,
    fill: "#000000",
    ...extra,
  })
  design.front = [mk("a"), mk("b", { locked: true })]
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={design} mode={mode} />)
  )
  await act(async () => state.editor?.selectLayers(["a", "b"]))
}

it("고객이 묶음을 지워도 잠긴 요소는 남는다", async () => {
  await twoLayers("customer")
  await act(async () => button("selection.delete")?.click())

  expect(state.editor?.design.front.map((l) => l.id)).toEqual(["b"])
})

it("디자이너는 묶음을 그대로 지운다", async () => {
  await twoLayers("designer")
  await act(async () => state.editor?.removeGroup())

  expect(state.editor?.design.front).toEqual([])
})

it("속성 시트가 열리면 도구 시트는 숨는다", async () => {
  await withText()
  await act(async () => {
    state.editor?.setTool("layers")
    state.editor?.setPanelOpen(true)
  })
  const sheets = () =>
    Array.from(
      host.querySelectorAll<HTMLElement>('[data-testid="mobile-sheet"]')
    )
  expect(sheets().filter((s) => !s.hidden)).toHaveLength(1)

  await act(async () => button("selection.edit")?.click())
  const open = sheets().filter((s) => !s.hidden)

  expect(open).toHaveLength(1)
  expect(open[0].querySelector("textarea")).not.toBeNull()
})

it("고객이 묶음을 잘라 내도 잠긴 요소는 남고 클립보드에는 나머지만 든다", async () => {
  await twoLayers("customer")
  await act(async () => state.editor?.cutSelected())

  expect(state.editor?.design.front.map((l) => l.id)).toEqual(["b"])
  expect(state.editor?.copied.map((l) => l.id)).toEqual(["a"])
})

it("더보기와 속성 시트는 같이 열려 있지 않다", async () => {
  await withText()
  const visible = () =>
    Array.from(host.querySelectorAll<HTMLElement>("section")).filter(
      (s) => !s.hidden
    )

  await act(async () => button("selection.color")?.click())
  expect(visible()).toHaveLength(1)

  await act(async () => q('button[aria-label="more"]')?.click())
  expect(visible()).toHaveLength(1)
  expect(
    visible()[0].querySelector('[data-testid="more-sheet"]')
  ).not.toBeNull()

  await act(async () => button("selection.size")?.click())
  expect(visible()).toHaveLength(1)
  expect(visible()[0].querySelector('[data-testid="more-sheet"]')).toBeNull()
})

const renderSide = async (node: React.ReactNode) => {
  const el = document.createElement("div")
  document.body.append(el)
  const r = createRoot(el)
  await act(async () => r.render(node))

  return {
    el,
    done: async () => {
      await act(async () => r.unmount())
      el.remove()
    },
  }
}

const mountWith = async (mode: "customer" | "designer") => {
  state.compact = true
  const design = newDesign("mini")
  design.front = [
    {
      id: "r1",
      type: "rect",
      name: "r1",
      x: 1,
      y: 1,
      width: 5,
      height: 5,
      fill: "#000000",
    },
  ]
  await act(async () =>
    root.render(<AlmondTemplateEditor initialDesign={design} mode={mode} />)
  )
}

it("디자이너는 좁은 폭에서도 이름 바꾸기·그리기 완료 버튼이 없다", async () => {
  await mountWith("designer")
  const editor = state.editor as AlmondEditor
  const side = await renderSide(
    <>
      <LayersPanel editor={editor} />
      <DrawToolbar editor={editor} />
    </>
  )

  expect(side.el.querySelector('button[aria-label="mobile.rename"]')).toBeNull()
  expect(side.el.textContent).not.toContain("mobile.selection.done")
  await side.done()
})

it("고객은 좁은 폭에서 이름 바꾸기 버튼이 레이어마다 있다", async () => {
  await mountWith("customer")
  const side = await renderSide(
    <LayersPanel editor={state.editor as AlmondEditor} />
  )

  expect(
    side.el.querySelector('button[aria-label="mobile.rename"]')
  ).not.toBeNull()
  await side.done()
})

it("고객은 좁은 폭에서 그리기 완료 버튼이 있다", async () => {
  await mountWith("customer")
  const side = await renderSide(
    <DrawToolbar editor={state.editor as AlmondEditor} />
  )

  expect(side.el.textContent).toContain("mobile.selection.done")
  await side.done()
})

it("디자이너 미리보기 아래 줄은 좁은 폭에서도 PC 배치 그대로다", async () => {
  await mountWith("designer")
  await act(async () => state.editor?.setPreview(true))
  const footer = q(
    '[role="dialog"][aria-label="시안 미리보기"] > div:last-child'
  )

  expect(footer?.className).not.toContain("flex-col")
  expect(footer?.className).toContain("justify-end")
})

it("고객 미리보기 아래 줄은 좁은 폭에서 세로로 쌓인다", async () => {
  await mountWith("customer")
  await act(async () => state.editor?.setPreview(true))
  const footer = q(
    '[role="dialog"][aria-label="시안 미리보기"] > div:last-child'
  )

  expect(footer?.className).toContain("flex-col")
})

const mountHint = async (
  compact: boolean,
  props: { signedIn?: boolean; mode?: "designer" }
) => {
  state.compact = compact
  state.loadFailed = false
  await act(async () =>
    root.render(
      <AlmondTemplateEditor initialDesign={newDesign("mini")} {...props} />
    )
  )
}

it("로그인하지 않은 고객에게 저장 근처에 로그인 안내를 보여 준다", async () => {
  await mountHint(false, { signedIn: false })
  expect(q("header")?.textContent).toContain("auth.hint")

  await mountHint(true, { signedIn: false })
  expect(q('[data-testid="more-sheet"]')?.textContent).toContain("auth.hint")
})

it("로그인한 고객과 디자이너에게는 안내가 없다", async () => {
  await mountHint(false, {})
  expect(host.textContent).not.toContain("auth.hint")

  await mountHint(true, {})
  expect(host.textContent).not.toContain("auth.hint")

  await mountHint(false, { mode: "designer", signedIn: false })
  expect(host.textContent).not.toContain("auth.hint")
})

it("팝업 로그인 신호를 받으면 안내가 사라진다", async () => {
  const listeners: Array<() => void> = []
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      set onmessage(handler: () => void) {
        listeners.push(handler)
      }
      close() {}
    }
  )
  await mountHint(false, { signedIn: false })
  expect(host.textContent).toContain("auth.hint")

  await act(async () => listeners.forEach((fn) => fn()))
  expect(host.textContent).not.toContain("auth.hint")
})
