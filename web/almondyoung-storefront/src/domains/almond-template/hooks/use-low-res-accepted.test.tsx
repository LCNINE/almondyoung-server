// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { newDesign, type Layer } from "../lib/document"
import {
  markFontFailed,
  resetFailedFonts,
  uploadedFontValue,
} from "../lib/fonts"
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

describe("글꼴을 못 불러온 요소", () => {
  const FAMILY = "AF0199a1b2c3d47e5f80718293a4b5c6d7"
  const text: Layer = {
    id: "t",
    name: "문구",
    type: "text",
    x: 5,
    y: 5,
    width: 40,
    height: 10,
    fill: "#000000",
    text: "안녕",
    fontFamily: uploadedFontValue(FAMILY),
  }

  afterEach(() => resetFailedFonts())

  it("글꼴 불러오기가 실패했으면 확인 목록에 알린다", async () => {
    markFontFailed(FAMILY)
    await mount([text])
    await act(async () => editor.complete())

    expect(editor.fontWarning).toBe(true)
    expect(editor.preview).toBe(false)
  })

  it("실패가 없으면 알리지 않는다", async () => {
    await mount([text])
    await act(async () => editor.complete())

    expect(editor.fontWarning).toBe(false)
  })

  it("흐린 사진 표시는 글꼴 경고와 섞이지 않는다", async () => {
    markFontFailed(FAMILY)
    await mount([text])
    await act(async () => editor.complete())
    await act(async () => editor.proceedAnyway())

    expect(orderParams.last?.lowResAccepted).toBe(false)
  })
})
