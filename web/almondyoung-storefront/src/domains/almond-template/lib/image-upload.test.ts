import { expect, it, vi } from "vitest"
import {
  downscaleSize,
  isHeic,
  outputType,
  prepareUpload,
  uploadPlan,
} from "./image-upload"

it("HEIC 는 형식이나 확장자로 알아본다", () => {
  expect(isHeic({ type: "image/heic", name: "a.jpg" })).toBe(true)
  expect(isHeic({ type: "", name: "IMG_0001.HEIC" })).toBe(true)
  expect(isHeic({ type: "image/jpeg", name: "a.jpg" })).toBe(false)
})

it("4MB 를 넘는 JPG 는 거절하지 않고 줄인다", () => {
  expect(
    uploadPlan({ type: "image/jpeg", name: "a.jpg", size: 9_000_000 })
  ).toBe("downscale")
  expect(
    uploadPlan({ type: "image/jpeg", name: "a.jpg", size: 1_000_000 })
  ).toBe("as-is")
  expect(uploadPlan({ type: "image/gif", name: "a.gif", size: 10 })).toBe(
    "unsupported"
  )
  expect(uploadPlan({ type: "image/heif", name: "a.heif", size: 10 })).toBe(
    "heic"
  )
})

it("긴 변을 기준으로 비율을 지켜 줄인다", () => {
  expect(downscaleSize(6000, 4000, 4000)).toEqual({ width: 4000, height: 2667 })
  expect(downscaleSize(3000, 4000, 4000)).toEqual({ width: 3000, height: 4000 })
  expect(downscaleSize(10000, 1, 4000)).toEqual({ width: 4000, height: 1 })
})

it("투명 배경이 있을 수 있는 PNG·WebP 는 PNG 로, 나머지는 JPG 로 다시 만든다", () => {
  expect(outputType("downscale", "image/png")).toBe("image/png")
  expect(outputType("downscale", "image/jpeg")).toBe("image/jpeg")
  expect(outputType("heic", "image/heic")).toBe("image/jpeg")
})

const IOS_CANVAS_AREA = 16_777_216

const stubPhone = (source: { width: number; height: number }) => {
  const canvases: { width: number; height: number }[] = []
  const tried: { width: number; height: number }[] = []
  let failNext = false

  vi.stubGlobal("createImageBitmap", async (input: unknown) => {
    const size = input instanceof File ? source : tried[tried.length - 1]

    return { width: size.width, height: size.height, close: vi.fn() }
  })
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => {
          tried.push({ width: canvas.width, height: canvas.height })
          if (failNext) {
            failNext = false

            return null
          }

          if (canvas.width * canvas.height > IOS_CANVAS_AREA) return null

          return { drawImage: vi.fn() }
        },
        toBlob: (resolve: (blob: Blob | null) => void) =>
          resolve(new Blob(["x"], { type: "image/jpeg" })),
      }
      canvases.push(canvas)

      return canvas
    },
  })

  return {
    canvases,
    tried,
    failNextContext: () => {
      failNext = true
    },
  }
}

const bigJpeg = () =>
  new File([new Uint8Array(5 * 1024 * 1024)], "a.jpg", { type: "image/jpeg" })

it("아이폰 캔버스 한도를 넘는 사진은 한도 안의 크기부터 다시 담는다", async () => {
  const phone = stubPhone({ width: 5712, height: 4284 })

  const result = await prepareUpload(bigJpeg())

  expect(result.ok).toBe(true)
  expect(phone.tried[0].width * phone.tried[0].height).toBeLessThanOrEqual(
    IOS_CANVAS_AREA
  )
  if (result.ok) expect(result.pixelWidth).toBe(4000)
  expect(phone.canvases.every((canvas) => canvas.width === 0)).toBe(true)

  vi.unstubAllGlobals()
})

it("한 크기에서 캔버스를 못 얻으면 더 작은 크기로 넘어간다", async () => {
  const phone = stubPhone({ width: 3000, height: 2000 })
  phone.failNextContext()

  const result = await prepareUpload(bigJpeg())

  expect(result.ok).toBe(true)
  if (result.ok) expect(result.pixelWidth).toBe(2400)

  vi.unstubAllGlobals()
})
