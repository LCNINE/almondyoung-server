import { describe, expect, it } from "vitest"
import { parseSnowProgress } from "./snow-storage"

describe("parseSnowProgress", () => {
  it("같은 테마면 쌓인 만큼 이어 간다", () => {
    expect(parseSnowProgress("theme-1|0.4", "theme-1")).toBe(0.4)
  })

  it("다른 테마이거나 값이 깨졌으면 처음부터 쌓는다", () => {
    expect(parseSnowProgress("theme-1|0.4", "theme-2")).toBe(0)
    expect(parseSnowProgress("theme-1|abc", "theme-1")).toBe(0)
    expect(parseSnowProgress(null, "theme-1")).toBe(0)
  })

  it("범위를 벗어난 값은 0~1 로 맞춘다", () => {
    expect(parseSnowProgress("theme-1|9", "theme-1")).toBe(1)
  })
})
