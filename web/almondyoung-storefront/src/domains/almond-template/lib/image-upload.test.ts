import { expect, it } from "vitest"
import { downscaleSize, isHeic, outputType, uploadPlan } from "./image-upload"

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
