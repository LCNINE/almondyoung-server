import { describe, expect, it } from "vitest"
import { issuesDecision } from "./issues-decision"

describe("issuesDecision", () => {
  it("막는 항목이 없고 흰 띠만 있으면 그대로 진행할 수 있다", () => {
    expect(issuesDecision([], [], ["흰 띠"])).toEqual({
      blocking: [],
      canProceed: true,
    })
  })

  it("막는 항목이 있으면 진행할 수 없다", () => {
    const result = issuesDecision(["막힘"], [], ["흰 띠"])

    expect(result.blocking).toEqual(["막힘"])
    expect(result.canProceed).toBe(false)
  })

  it("해상도 경고만 있어도 진행할 수 있고, 아무것도 없으면 진행 대상이 아니다", () => {
    expect(issuesDecision(["흐림"], ["흐림"], []).canProceed).toBe(true)
    expect(issuesDecision([], [], []).canProceed).toBe(false)
  })
})
