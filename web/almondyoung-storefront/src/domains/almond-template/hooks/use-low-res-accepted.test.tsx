// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { newDesign, type Layer } from "../lib/document"
import { useAlmondEditor, type AlmondEditor } from "./use-almond-editor"

const orderParams = vi.hoisted(() => ({
  last: undefined as { lowResAccepted?: boolean } | undefined,
}))

vi.mock("./use-auth-retry", () => ({ useAuthRetry: () => ({}) }))
vi.mock("./use-template-storage", () => ({ useTemplateStorage: () => ({}) }))
vi.mock("./use-design-order", () => ({
  useDesignOrder: (params: { lowResAccepted?: boolean }) => {
    orderParams.last = params

    return {}
  },
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const blurry: Layer = {
  id: "photo",
  name: "사진",
  type: "image",
  x: 10,
  y: 10,
  width: 40,
  height: 20,
  fill: "#ffffff",
  image: "data:image/png;base64,AA==",
  pixelWidth: 20,
  pixelHeight: 10,
}

let root: Root
let host: HTMLDivElement
let editor: AlmondEditor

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

async function mount(
  layers: Layer[],
  mode: "customer" | "designer" = "customer"
) {
  const design = newDesign("card")
  design.front = layers

  function Harness() {
    editor = useAlmondEditor({ initialDesign: design, mode })

    return null
  }

  await act(async () => root.render(<Harness />))
}

describe("흐린 사진으로 진행한 사실", () => {
  it("경고를 보고 그대로 진행하면 주문에 남긴다", async () => {
    await mount([blurry])
    await act(async () => editor.complete())

    expect(editor.warnings.length).toBeGreaterThan(0)

    await act(async () => editor.proceedAnyway())

    expect(orderParams.last?.lowResAccepted).toBe(true)
  })

  it("경고가 없으면 남기지 않는다", async () => {
    await mount([{ ...blurry, pixelWidth: 4000, pixelHeight: 2000 }])
    await act(async () => editor.complete())

    expect(orderParams.last?.lowResAccepted).toBe(false)
  })

  it("진행한 뒤 흐린 사진을 고치면 지운다", async () => {
    await mount([blurry])
    await act(async () => editor.complete())
    await act(async () => editor.proceedAnyway())
    await act(async () =>
      editor.change({
        ...editor.design,
        front: [{ ...blurry, pixelWidth: 4000, pixelHeight: 2000 }],
      })
    )

    expect(orderParams.last?.lowResAccepted).toBe(false)
  })

  it("디자이너 모드는 남기지 않는다", async () => {
    await mount([blurry], "designer")
    await act(async () => editor.complete())
    await act(async () => editor.proceedAnyway())

    expect(orderParams.last?.lowResAccepted).toBe(false)
  })
})
