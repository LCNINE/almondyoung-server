import { describe, expect, it } from "vitest"
import { periodMonth, seoulDay } from "./dates"

describe("dates", () => {
  it("reads the day in Seoul", () => {
    expect(seoulDay("2026-11-30T20:00:00Z")).toEqual({ month: 12, day: 1 })
    expect(seoulDay("2026-12-16T09:00:00+09:00")).toEqual({ month: 12, day: 16 })
  })

  it("reads the month of a period", () => {
    expect(periodMonth("2026-11")).toBe(11)
  })
})
