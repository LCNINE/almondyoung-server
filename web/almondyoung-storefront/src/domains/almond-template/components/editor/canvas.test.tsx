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
