import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, expect, it, vi } from "vitest"
import { newDesign, updateLayer } from "../lib/document"
import { makeLayer } from "../lib/layer"
import { useImageTools } from "./use-image-tools"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("../lib/image-previews", () => ({
  rememberPreview: vi.fn().mockResolvedValue(undefined),
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("replaces a photo without losing effects and clears the old crop", async () => {
  let design = newDesign("card")
  design.front = [
    {
      ...makeLayer("image", design),
      image: "data:image/png;base64,b2xk",
      originalImage: "data:image/png;base64,b2xk",
      imageFilter: "sepia",
      imageMotionBlur: 75,
      imageMotionMix: 80,
      photoEffects: { gloss: 20 },
      imageMotionMask: { shape: "scratch", x: 0, y: 20, width: 70, height: 30 },
      crop: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 },
    },
  ]
  const close = vi.fn()
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width: 800, height: 1200, close })
  )
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:image/png;base64,bmV3"
      onload?: () => void
      readAsDataURL() {
        this.onload?.()
      }
    }
  )
  let tools: ReturnType<typeof useImageTools> | undefined
  function Harness() {
    tools = useImageTools({
      design,
      side: "front",
      layers: design.front,
      selected: design.front[0],
      change: (next) => {
        design = next
      },
      patch: (id, value) => {
        design = updateLayer(design, "front", id, value)
      },
      setSelectedId: vi.fn(),
      setMessage: vi.fn(),
    })
    return null
  }
  renderToStaticMarkup(createElement(Harness))
  await tools!.imageFile(
    new File(["photo"], "replacement.png", { type: "image/png" }),
    "frame"
  )
  expect(design.front[0]).toMatchObject({
    image: "data:image/png;base64,bmV3",
    pixelWidth: 800,
    pixelHeight: 1200,
    imageMotionBlur: 75,
    imageMotionMix: 80,
    photoEffects: { gloss: 20 },
    imageMotionMask: { shape: "scratch" },
  })
  expect(design.front[0].crop).toBeUndefined()
  expect(design.front[0].originalImage).toBeUndefined()
  expect(design.front[0].imageFilter).toBeUndefined()
  expect(close).toHaveBeenCalledOnce()
})

function mountTools(mode: "customer" | "designer") {
  const design = newDesign("card")
  design.front = [{ ...makeLayer("frame", design) }]
  const patch = vi.fn()
  const setMessage = vi.fn()
  let tools: ReturnType<typeof useImageTools> | undefined
  function Harness() {
    tools = useImageTools({
      mode,
      design,
      side: "front",
      layers: design.front,
      selected: design.front[0],
      change: vi.fn(),
      patch,
      setSelectedId: vi.fn(),
      setMessage,
    })
    return null
  }
  renderToStaticMarkup(createElement(Harness))

  return { tools: tools!, patch, setMessage }
}

const bigPhoto = () =>
  new File([new Uint8Array(9_000_000)], "a.jpg", { type: "image/jpeg" })

it("고객이 올린 6000×4000 큰 사진은 4000×2667 로 줄여 넣는다", async () => {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width: 6000, height: 4000, close: vi.fn() })
  )
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:image/jpeg;base64,c21hbGw="
      onload?: () => void
      readAsDataURL() {
        this.onload?.()
      }
    }
  )
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (callback: (blob: Blob) => void) =>
        callback(new Blob([new Uint8Array(2_000_000)])),
    }),
  })
  const { tools, patch } = mountTools("customer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(patch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ pixelWidth: 4000, pixelHeight: 2667 })
  )
})

it("브라우저가 못 여는 HEIC 는 JPG 로 바꿔 달라고 알린다", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("x")))
  const { tools, setMessage } = mountTools("customer")
  await tools.imageFile(
    new File(["x"], "IMG_1.HEIC", { type: "image/heic" }),
    "frame"
  )
  expect(setMessage).toHaveBeenCalledWith("upload.heic", expect.anything())
})

it("디자이너는 지금처럼 4MB 넘는 사진을 받지 않는다", async () => {
  const bitmap = vi.fn()
  vi.stubGlobal("createImageBitmap", bitmap)
  const { tools, setMessage } = mountTools("designer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(setMessage).toHaveBeenCalledWith(
    "PNG/JPG/WebP 4MB 이하 이미지만 사용할 수 있습니다."
  )
  expect(bitmap).not.toHaveBeenCalled()
})
