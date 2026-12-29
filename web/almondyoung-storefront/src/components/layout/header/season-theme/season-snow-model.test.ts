import { describe, expect, it } from "vitest"
import { isLowEnd, isSlowRendering } from "@packages/season-snow/device"
import { createPile, flakeCount, pileRatio } from "@packages/season-snow/model"

describe("눈을 띄우지 않을 기기", () => {
  const capable = { reducedMotion: false, effectiveType: "4g", deviceMemory: 8 }

  it("움직임 줄이기·데이터 절약·느린 네트워크·적은 메모리를 거른다", () => {
    expect(isLowEnd(capable)).toBe(false)
    expect(isLowEnd({ ...capable, reducedMotion: true })).toBe(true)
    expect(isLowEnd({ ...capable, saveData: true })).toBe(true)
    expect(isLowEnd({ ...capable, effectiveType: "slow-2g" })).toBe(true)
    expect(isLowEnd({ ...capable, effectiveType: "3g" })).toBe(true)
    expect(isLowEnd({ ...capable, deviceMemory: 2 })).toBe(true)
  })

  it("값을 주지 않는 브라우저는 일단 통과시킨다", () => {
    expect(isLowEnd({ reducedMotion: false })).toBe(false)
  })

  it("한두 번 멈칫한 것은 넘기고 계속 느리면 거른다", () => {
    expect(isSlowRendering([...Array(88).fill(16.7), 900, 1200])).toBe(false)
    expect(isSlowRendering(Array(90).fill(33))).toBe(true)
  })
})

describe("쌓인 눈", () => {
  it("다 쌓이면 정한 높이를 넘지 않고 양 끝은 낮다", () => {
    const { heights, paces } = createPile(760, 15, 760)

    expect(Math.max(...heights)).toBeGreaterThan(8)
    expect(Math.max(...heights)).toBeLessThanOrEqual(15)
    expect(heights[0]).toBeLessThan(5)
    expect(heights[heights.length - 1]).toBeLessThan(5)
    expect(paces.every((pace) => pileRatio(1, pace) === 1)).toBe(true)
    expect(paces.every((pace) => pileRatio(0, pace) === 0)).toBe(true)
  })

  it("양을 올리면 눈송이가 늘어난다", () => {
    expect(flakeCount(1440, "low")).toBeLessThan(flakeCount(1440, "medium"))
    expect(flakeCount(1440, "medium")).toBeLessThan(flakeCount(1440, "high"))
  })
})
