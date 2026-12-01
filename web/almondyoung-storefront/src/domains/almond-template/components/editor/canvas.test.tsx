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
