import { describe, expect, it } from "vitest"
import { clampToViewport, previewScale } from "./popover-place"

describe("clampToViewport", () => {
  it("1440 화면에서는 색 고르기 위치를 그대로 둔다", () => {
    expect(
      clampToViewport(
        { left: 450, top: 200 },
        { width: 352, height: 490 },
        { width: 1440, height: 900 }
      )
    ).toEqual({ left: 450, top: 200 })
  })

  it("390 화면에서 오른쪽으로 넘치면 안으로 당긴다", () => {
    expect(
      clampToViewport(
        { left: 399, top: 200 },
        { width: 352, height: 490 },
        { width: 390, height: 844 }
      ).left
    ).toBe(30)
  })

  it("위 경계가 아래 경계보다 우선한다", () => {
    expect(
      clampToViewport(
        { left: 0, top: 300 },
        { width: 100, height: 490 },
        { width: 390, height: 400 }
      ).top
    ).toBe(8)
  })
})

describe("previewScale", () => {
  it("미리보기는 1440 에서 지금 계산과 같다", () => {
    expect(
      previewScale({ widthMm: 90, heightMm: 50 }, { width: 1440, height: 900 })
    ).toBeCloseTo(Math.min(700 / 90, 690 / 50))
  })

  it("미리보기는 390 에서 화면 폭에 맞춘다", () => {
    expect(
      previewScale({ widthMm: 90, heightMm: 50 }, { width: 390, height: 844 })
    ).toBeCloseTo(358 / 90)
  })
})
