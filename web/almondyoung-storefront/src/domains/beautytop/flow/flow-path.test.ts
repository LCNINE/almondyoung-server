import { describe, expect, it } from "vitest"
import { isBeautytopFlowPath } from "./flow-path"

describe("isBeautytopFlowPath", () => {
  it("뷰티탑 화면과 개업 레이더 화면은 맞고 다른 화면은 아니다", () => {
    expect(isBeautytopFlowPath("/kr/beautytop")).toBe(true)
    expect(isBeautytopFlowPath("/kr/beautytop/search")).toBe(true)
    expect(isBeautytopFlowPath("/kr/beautytop/12/area/map")).toBe(true)
    expect(isBeautytopFlowPath("/kr/beautytop/opening")).toBe(true)
    expect(isBeautytopFlowPath("/kr/beautytop/opening/a/b")).toBe(true)
    expect(isBeautytopFlowPath("/kr/products")).toBe(false)
    expect(isBeautytopFlowPath("/kr/products/beautytop")).toBe(false)
    expect(isBeautytopFlowPath(null)).toBe(false)
  })
})
