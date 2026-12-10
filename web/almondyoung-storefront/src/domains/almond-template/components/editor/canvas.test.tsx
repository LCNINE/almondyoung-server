// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { newDesign, type Layer } from "../../lib/document"
import { useAlmondEditor } from "../../hooks/use-almond-editor"
import { Canvas } from "./canvas"

vi.mock("../../hooks/use-auth-retry", () => ({ useAuthRetry: () => ({}) }))
vi.mock("../../hooks/use-template-storage", () => ({
  useTemplateStorage: () => ({}),
}))
vi.mock("../../hooks/use-design-order", () => ({ useDesignOrder: () => ({}) }))
const compactMock = vi.hoisted(() => ({ value: false }))
vi.mock("../../hooks/use-compact-layout", async (original) => ({
  ...(await original<typeof import("../../hooks/use-compact-layout")>()),
  useCompactLayout: (mode: string) => compactMock.value && mode === "customer",
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

const rect = (id: string, rest: Partial<Layer> = {}): Layer => ({
  id,
  name: id,
  type: "rect",
  x: 0,
  y: 0,
  width: 20,
  height: 20,
  fill: "#ffffff",
  ...rest,
})

it("종이를 덮은 잠긴 레이어는 클릭을 받지 않아 아래 요소가 잡힌다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)

  const design = newDesign("mini")
  design.front = [rect("star"), rect("texture", { locked: true })]
  const Harness = () => {
    const editor = useAlmondEditor({ initialDesign: design })

    return <Canvas editor={editor} />
  }
  await act(async () => root.render(<Harness />))

  const [star, texture] = Array.from(
    host.querySelectorAll('g[clip-path="url(#almond-print-area)"] > g[class]')
  )
  expect(star.classList).not.toContain("pointer-events-none")
  expect(texture.classList).toContain("pointer-events-none")

  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mountUnsafe = async (
  mode: "customer" | "designer",
  { y = 0, x = 0, forceShow = false } = {}
) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const design = newDesign("mini")
  design.front = [
    {
      id: "edge",
      name: "edge",
      type: "text",
      text: "가장자리",
      x,
      y,
      width: 30,
      height: 5,
      fill: "#000000",
      fontSize: 5,
    },
  ]
  const Harness = () => {
    const editor = useAlmondEditor({ initialDesign: design, mode })

    return (
      <Canvas editor={forceShow ? { ...editor, showUnsafe: true } : editor} />
    )
  }
  await act(async () => root.render(<Harness />))

  return {
    host,
    cleanup: async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    },
  }
}

it("고객 모드는 검사 전에도 안전선 밖 글자에 빨간 상자와 이유를 붙인다", async () => {
  const { host, cleanup } = await mountUnsafe("customer")

  expect(host.querySelector("rect[stroke='#ef4444']")).not.toBeNull()
  expect(
    host.querySelector("[data-testid='unsafe-label-edge']")?.textContent
  ).toBe("unsafeLabel")

  await cleanup()
})

it("이유 글자는 디자인 오른쪽 절반의 상자면 오른쪽 끝에 맞춰 붙는다", async () => {
  const right = await mountUnsafe("customer", { x: 110 })
  const box = right.host.querySelector("rect[stroke='#ef4444']")
  const label = right.host.querySelector("[data-testid='unsafe-label-edge']")
  expect(label?.getAttribute("text-anchor")).toBe("end")
  expect(Number(label?.getAttribute("x"))).toBeCloseTo(
    Number(box?.getAttribute("x")) + Number(box?.getAttribute("width"))
  )
  await right.cleanup()

  const left = await mountUnsafe("customer")
  expect(
    left.host
      .querySelector("[data-testid='unsafe-label-edge']")
      ?.getAttribute("text-anchor")
  ).toBe("start")
  await left.cleanup()
})

it("디자이너 모드는 검사 전에 안전선 표시를 그리지 않는다", async () => {
  const { host, cleanup } = await mountUnsafe("designer")

  expect(host.querySelector("rect[stroke='#ef4444']")).toBeNull()
  expect(host.querySelector("[data-testid='unsafe-label-edge']")).toBeNull()

  await cleanup()
})

it("디자이너는 검사에 걸려도 빨간 상자만 보고 이유 글자는 보지 않는다", async () => {
  const { host, cleanup } = await mountUnsafe("designer", { forceShow: true })

  expect(host.querySelector("rect[stroke='#ef4444']")).not.toBeNull()
  expect(host.querySelector("[data-testid='unsafe-label-edge']")).toBeNull()

  await cleanup()
})

it("이유 글자는 위에 자리가 있으면 상자 위에, 디자인 맨 위면 상자 아래에 붙는다", async () => {
  const roomy = await mountUnsafe("customer", { y: 20 })
  const roomyBox = roomy.host.querySelector("rect[stroke='#ef4444']")
  const roomyLabel = roomy.host.querySelector(
    "[data-testid='unsafe-label-edge']"
  )
  expect(Number(roomyLabel?.getAttribute("y"))).toBeLessThan(
    Number(roomyBox?.getAttribute("y"))
  )
  await roomy.cleanup()

  const top = await mountUnsafe("customer", { y: 0 })
  const topBox = top.host.querySelector("rect[stroke='#ef4444']")
  const topLabel = top.host.querySelector("[data-testid='unsafe-label-edge']")
  expect(Number(topLabel?.getAttribute("y"))).toBeGreaterThan(
    Number(topBox?.getAttribute("y")) + Number(topBox?.getAttribute("height"))
  )
  await top.cleanup()
})

const touch = (
  target: Element,
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number
) => {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY })
  Object.defineProperty(event, "pointerId", { value: pointerId })
  Object.defineProperty(event, "pointerType", { value: "touch" })
  act(() => {
    target.dispatchEvent(event)
  })
}

let captureOriginals: {
  set: typeof Element.prototype.setPointerCapture
  has: typeof Element.prototype.hasPointerCapture
  release: typeof Element.prototype.releasePointerCapture
}
const captureHeld = new Set<number>()

const mountTouch = async (compact: boolean) => {
  compactMock.value = compact
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  captureOriginals = {
    set: Element.prototype.setPointerCapture,
    has: Element.prototype.hasPointerCapture,
    release: Element.prototype.releasePointerCapture,
  }
  captureHeld.clear()
  Element.prototype.setPointerCapture = vi.fn((id: number) => {
    captureHeld.add(id)
  })
  Element.prototype.hasPointerCapture = vi.fn((id: number) =>
    captureHeld.has(id)
  )
  Element.prototype.releasePointerCapture = vi.fn((id: number) => {
    captureHeld.delete(id)
  })
  vi.spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 360,
    height: 200,
    right: 360,
    bottom: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const design = newDesign("mini")
  design.front = [rect("big", { x: 10, y: 10, width: 60, height: 40 })]
  let current!: ReturnType<typeof useAlmondEditor>
  const Harness = () => {
    const editor = useAlmondEditor({ initialDesign: design, mode: "customer" })
    current = editor

    return <Canvas editor={editor} />
  }
  await act(async () => root.render(<Harness />))

  return {
    host,
    editor: () => current,
    cleanup: async () => {
      compactMock.value = false
      Element.prototype.setPointerCapture = captureOriginals.set
      Element.prototype.hasPointerCapture = captureOriginals.has
      Element.prototype.releasePointerCapture = captureOriginals.release
      await act(async () => root.unmount())
      host.remove()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    },
  }
}

it("모바일 캔버스 영역은 브라우저 터치 스크롤을 끈다", async () => {
  const mobile = await mountTouch(true)
  const mobileArea = mobile.host.querySelector("div.flex-1")!
  expect(mobileArea.classList.contains("overflow-auto")).toBe(true)
  expect(mobileArea.classList.contains("touch-none")).toBe(true)
  await mobile.cleanup()

  const desktop = await mountTouch(false)
  expect(desktop.host.querySelector("div.flex-1")?.className).not.toContain(
    "touch-none"
  )
  await desktop.cleanup()
})

it("연필 안내 말풍선은 폰 배치에서만 화면 폭에 맞춰 줄바꿈된다", async () => {
  const bubble = async (compact: boolean) => {
    const { host, editor, cleanup } = await mountTouch(compact)
    act(() => editor().togglePencil())
    const className =
      Array.from(host.querySelectorAll<HTMLElement>("p")).find((p) =>
        p.textContent?.startsWith("ESC")
      )?.parentElement?.className ?? ""
    await cleanup()

    return className
  }
  const pc = await bubble(false)
  const phone = await bubble(true)

  expect(pc).toContain("min-w-[405px]")
  expect(pc).toContain("whitespace-nowrap")
  expect(pc).not.toContain("max-w-[95vw]")
  expect(phone).toContain("max-w-[95vw]")
  expect(phone).not.toContain("min-w-[405px]")
})

it("두 손가락을 벌리면 캔버스가 커진다", async () => {
  const { host, cleanup } = await mountTouch(true)
  const area = host.querySelector("div.flex-1")!
  const svg = host.querySelector("svg[role='img']") as SVGSVGElement
  const before = parseFloat(svg.style.width)

  touch(area, "pointerdown", 1, 100, 100)
  touch(area, "pointerdown", 2, 200, 100)
  touch(area, "pointermove", 2, 300, 100)

  expect(parseFloat(svg.style.width)).toBeCloseTo(before * 2)

  await cleanup()
})

it("요소를 끄는 중에 두 번째 손가락이 닿으면 요소가 제자리로 돌아간다", async () => {
  const { host, editor, cleanup } = await mountTouch(true)
  const area = host.querySelector("div.flex-1")!
  const svg = host.querySelector("svg[role='img']")!
  const layerG = host.querySelector(
    'g[clip-path="url(#almond-print-area)"] > g[class]'
  )!
  const historyBefore = editor().history.length

  touch(layerG, "pointerdown", 1, 50, 50)
  touch(svg, "pointermove", 1, 150, 50)
  expect(editor().design.front[0].x).not.toBe(10)

  touch(area, "pointerdown", 2, 200, 100)

  expect(editor().design.front[0].x).toBe(10)
  expect(editor().history.length).toBe(historyBefore)

  await cleanup()
})

it("모바일 손잡이의 투명 원 반경이 PC 보다 크다", async () => {
  const radius = async (compact: boolean) => {
    const { host, editor, cleanup } = await mountTouch(compact)
    act(() => editor().setSelectedId("big"))
    const svg = host.querySelector("svg[role='img']") as SVGSVGElement
    const scale = parseFloat(svg.style.width) / editor().design.widthMm
    const r =
      Number(
        host
          .querySelector(
            '[aria-label="se 크기 조절"] circle[fill="transparent"]'
          )
          ?.getAttribute("r")
      ) * scale
    await cleanup()

    return r
  }
  const pc = await radius(false)
  const phone = await radius(true)

  expect(phone / pc).toBeCloseTo(22 / 12)
})

it("연필로 긋는 중에 두 번째 손가락이 닿으면 그은 선은 버려진다", async () => {
  const { host, editor, cleanup } = await mountTouch(true)
  act(() => editor().togglePencil())
  const area = host.querySelector("div.flex-1")!
  const pad = host.querySelector("#pencil-draft rect")!
  const before = editor().design.front.length

  touch(pad, "pointerdown", 1, 50, 50)
  touch(pad, "pointermove", 1, 150, 80)
  touch(pad, "pointermove", 1, 250, 120)
  touch(area, "pointerdown", 2, 200, 100)
  touch(pad, "pointermove", 1, 300, 150)
  touch(pad, "pointerup", 1, 300, 150)

  expect(editor().design.front.length).toBe(before)

  await cleanup()
})

it("두 번째 손가락이 닿으면 끌던 요소의 포인터 잡기를 놓는다", async () => {
  const { host, cleanup } = await mountTouch(true)
  const area = host.querySelector("div.flex-1")!
  const layerG = host.querySelector(
    'g[clip-path="url(#almond-print-area)"] > g[class]'
  )!

  touch(layerG, "pointerdown", 1, 50, 50)
  expect(captureHeld.has(1)).toBe(true)

  touch(area, "pointerdown", 2, 200, 100)

  expect(captureHeld.has(1)).toBe(false)

  await cleanup()
})

it("핀치가 시작되면 손가락이 모두 떨어질 때까지 요소도 연필도 반응하지 않는다", async () => {
  const { host, editor, cleanup } = await mountTouch(true)
  const area = host.querySelector("div.flex-1")!
  const svg = host.querySelector("svg[role='img']")!
  const layerG = host.querySelector(
    'g[clip-path="url(#almond-print-area)"] > g[class]'
  )!

  touch(area, "pointerdown", 1, 100, 100)
  touch(area, "pointerdown", 2, 200, 100)
  touch(area, "pointerup", 2, 200, 100)
  touch(layerG, "pointerdown", 3, 50, 50)
  touch(svg, "pointermove", 3, 150, 50)

  expect(editor().design.front[0].x).toBe(10)

  touch(area, "pointerup", 3, 150, 50)
  touch(area, "pointerup", 1, 100, 100)
  touch(layerG, "pointerdown", 4, 50, 50)
  touch(svg, "pointermove", 4, 150, 50)

  expect(editor().design.front[0].x).not.toBe(10)

  await cleanup()
})

it("핀치 뒤 마지막 손가락을 캔버스 밖에서 떼도 다음 터치로 요소를 끌 수 있다", async () => {
  const { host, editor, cleanup } = await mountTouch(true)
  const area = host.querySelector("div.flex-1")!
  const svg = host.querySelector("svg[role='img']")!
  const layerG = host.querySelector(
    'g[clip-path="url(#almond-print-area)"] > g[class]'
  )!

  touch(layerG, "pointerdown", 1, 50, 50)
  touch(area, "pointerdown", 2, 200, 100)
  touch(area, "pointerup", 2, 200, 100)
  touch(document.body, "pointerup", 1, 100, 400)
  touch(layerG, "pointerdown", 3, 50, 50)
  touch(svg, "pointermove", 3, 150, 50)

  expect(editor().design.front[0].x).not.toBe(10)

  await cleanup()
})

it("핀치가 끝나기 전에 닿은 손가락으로는 연필 선이 시작되지 않는다", async () => {
  const { host, editor, cleanup } = await mountTouch(true)
  act(() => editor().togglePencil())
  const area = host.querySelector("div.flex-1")!
  const pad = host.querySelector("#pencil-draft rect")!
  const before = editor().design.front.length

  touch(area, "pointerdown", 1, 100, 100)
  touch(area, "pointerdown", 2, 200, 100)
  touch(area, "pointerup", 2, 200, 100)
  touch(pad, "pointerdown", 3, 50, 50)
  touch(pad, "pointermove", 3, 150, 80)
  touch(pad, "pointermove", 3, 250, 120)
  touch(pad, "pointerup", 3, 250, 120)

  expect(editor().design.front.length).toBe(before)

  await cleanup()
})

it("PC 에서 글자를 고치는 중에 캔버스가 바뀌어 사라져도 고친 글자가 남는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const design = newDesign("mini")
  design.front = [rect("t", { type: "text", text: "before", fontSize: 5 })]
  let current!: ReturnType<typeof useAlmondEditor>
  const Harness = ({ show }: { show: boolean }) => {
    const editor = useAlmondEditor({ initialDesign: design, mode: "customer" })
    current = editor

    return show ? <Canvas editor={editor} /> : null
  }
  await act(async () => root.render(<Harness show />))
  await act(async () => current.setSelectedId("t"))
  const svg = host.querySelector("svg[role='img']")!
  await act(async () => {
    svg.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  })
  const area = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="문구 수정"]'
  )!
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set
  await act(async () => {
    setter?.call(area, "after")
    area.dispatchEvent(new Event("input", { bubbles: true }))
  })

  await act(async () => root.render(<Harness show={false} />))

  expect(current.design.front[0].text).toBe("after")

  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
