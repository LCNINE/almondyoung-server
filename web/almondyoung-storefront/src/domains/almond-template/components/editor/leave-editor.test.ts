// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { leaveEditor } from "./editor-header"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

afterEach(() => vi.restoreAllMocks())

describe("leaveEditor", () => {
  it("저장하지 않은 변경이 있고 취소하면 아무 데도 가지 않는다", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {})
    const confirm = vi.fn(async () => false)

    await leaveEditor(true, confirm, "나갈까요?")

    expect(confirm).toHaveBeenCalledWith("나갈까요?")
    expect(back).not.toHaveBeenCalled()
  })

  it("확인하면 나간다", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {})
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      `${window.location.origin}/kr/products/p`
    )
    vi.spyOn(window.history, "length", "get").mockReturnValue(3)

    await leaveEditor(true, async () => true, "나갈까요?")

    expect(back).toHaveBeenCalledTimes(1)
  })

  it("변경이 없으면 묻지 않고 나간다", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {})
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      `${window.location.origin}/kr/products/p`
    )
    vi.spyOn(window.history, "length", "get").mockReturnValue(3)
    const confirm = vi.fn(async () => true)

    await leaveEditor(false, confirm, "나갈까요?")

    expect(confirm).not.toHaveBeenCalled()
    expect(back).toHaveBeenCalledTimes(1)
  })
})
