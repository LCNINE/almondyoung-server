import { describe, expect, it } from "vitest"
import {
  fitWithin,
  JPEG_QUALITIES,
  MAX_TOTAL_BYTES,
  prepareImages,
  withinBudget,
} from "./image-budget"

const MB = 1024 * 1024
const file = (name: string) => new File(["x"], name, { type: "image/png" })

describe("fitWithin", () => {
  it("긴 변을 2000px 로 맞추고 비율을 지킨다", () => {
    expect(fitWithin(1170, 2532)).toEqual({ width: 924, height: 2000 })
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500 })
  })

  it("작은 이미지는 키우지 않는다", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
  })
})

describe("withinBudget", () => {
  it("합계 4MB 까지 받는다", () => {
    expect(withinBudget([2 * MB, 2 * MB])).toBe(true)
    expect(withinBudget([2 * MB, 2 * MB, 1])).toBe(false)
    expect(MAX_TOTAL_BYTES).toBe(4 * MB)
  })
})

describe("prepareImages", () => {
  it("합계가 한도 안이면 첫 화질로 끝낸다", async () => {
    const qualities: number[] = []
    const result = await prepareImages([file("a.png"), file("b.png")], async (_f, quality) => {
      qualities.push(quality)
      return new Blob([new Uint8Array(MB)])
    })

    expect(result.ok).toBe(true)
    expect(result.ok && result.blobs.map((blob) => blob.size)).toEqual([MB, MB])
    expect(qualities).toEqual([JPEG_QUALITIES[0], JPEG_QUALITIES[0]])
  })

  it("합계가 넘으면 화질을 낮춰 다시 줄인다", async () => {
    const result = await prepareImages([file("a.png"), file("b.png")], async (_f, quality) =>
      new Blob([new Uint8Array(quality === JPEG_QUALITIES[2] ? MB : 3 * MB)])
    )

    expect(result.ok && result.blobs.map((blob) => blob.size)).toEqual([MB, MB])
  })

  it("가장 낮은 화질로도 넘으면 받지 않는다", async () => {
    const result = await prepareImages([file("a.png")], async () => new Blob([new Uint8Array(5 * MB)]))

    expect(result).toEqual({ ok: false, reason: "too_large" })
  })

  it("읽을 수 없는 이미지가 있으면 받지 않는다", async () => {
    const result = await prepareImages([file("a.png"), file("b.heic")], async (f) =>
      f.name.endsWith(".heic") ? null : new Blob(["ok"])
    )

    expect(result).toEqual({ ok: false, reason: "unreadable" })
  })
})
