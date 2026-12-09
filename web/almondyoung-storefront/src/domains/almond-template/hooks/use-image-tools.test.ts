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

const stubReader = () =>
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

// 인코딩 결과 크기를 차례로 돌려주는 가짜 캔버스
function stubCanvas(blobSizes: number[], fail = false) {
  const draws: number[][] = []
  const types: string[] = []
  let call = 0
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({
        drawImage: (_: unknown, __: number, ___: number, w: number, h: number) =>
          draws.push([w, h]),
      }),
      toBlob: (callback: (blob: Blob | null) => void, type: string) => {
        if (fail) throw new Error("toBlob")
        types.push(type)
        callback(new Blob([new Uint8Array(blobSizes[call++] ?? 9_000_000)]))
      },
    }),
  })

  return { draws, types }
}

it("고객이 올린 사진이 원래 크기 그대로 4MB 안에 들어가면 해상도를 줄이지 않는다", async () => {
  const original = { width: 4800, height: 3200, close: vi.fn() }
  const result = { width: 4800, height: 3200, close: vi.fn() }
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(result)
  )
  stubReader()
  const { draws, types } = stubCanvas([2_000_000])
  const { tools, patch } = mountTools("customer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(draws).toEqual([[4800, 3200]])
  expect(types).toEqual(["image/jpeg"])
  expect(patch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ pixelWidth: 4800, pixelHeight: 3200 })
  )
  expect(original.close).toHaveBeenCalledOnce()
  expect(result.close).toHaveBeenCalledOnce()
})

it("원래 크기가 4MB 를 넘으면 긴 변을 4000 으로 줄여 넣는다", async () => {
  const original = { width: 4800, height: 3200, close: vi.fn() }
  const result = { width: 4000, height: 2667, close: vi.fn() }
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(result)
  )
  stubReader()
  const { draws, types } = stubCanvas([5_000_000, 2_000_000])
  const { tools, patch } = mountTools("customer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(draws).toEqual([
    [4800, 3200],
    [4000, 2667],
  ])
  expect(patch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ pixelWidth: 4000, pixelHeight: 2667 })
  )
  expect(types).toEqual(["image/jpeg", "image/jpeg"])
  expect(original.close).toHaveBeenCalledOnce()
  expect(result.close).toHaveBeenCalledOnce()
})

it("줄이는 도중 예외가 나면 읽지 못했다고 알리고 원본 비트맵을 닫는다", async () => {
  const original = { width: 6000, height: 4000, close: vi.fn() }
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(original))
  stubCanvas([], true)
  const { tools, setMessage, patch } = mountTools("customer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(setMessage).toHaveBeenCalledWith(
    expect.stringContaining("이미지를 읽지 못했습니다"),
    expect.anything()
  )
  expect(patch).not.toHaveBeenCalled()
  expect(original.close).toHaveBeenCalledOnce()
})

it("끝까지 4MB 를 못 맞추면 너무 크다고 알리고 원본 비트맵을 닫는다", async () => {
  const original = { width: 6000, height: 4000, close: vi.fn() }
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(original))
  stubCanvas([])
  const { tools, setMessage } = mountTools("customer")
  await tools.imageFile(bigPhoto(), "frame")
  expect(setMessage).toHaveBeenCalledWith("upload.tooLarge", expect.anything())
  expect(original.close).toHaveBeenCalledOnce()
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
