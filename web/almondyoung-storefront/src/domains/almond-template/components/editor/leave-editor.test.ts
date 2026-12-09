// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { leaveEditor } from "./editor-header"

const navigate = vi.hoisted(() => vi.fn())

vi.mock("../../lib/edit-link", async (original) => ({
  ...(await original<typeof import("../../lib/edit-link")>()),
  navigateTo: navigate,
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

afterEach(() => {
  vi.restoreAllMocks()
  navigate.mockReset()
})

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

  it("다른 사이트에서 바로 왔으면 뒤로 가지 않고 템플릿 목록으로 간다", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {})
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://search.example/q"
    )
    vi.spyOn(window.history, "length", "get").mockReturnValue(3)

    await leaveEditor(false, async () => true, "나갈까요?")

    expect(back).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith("/kr/almond-template")
  })

  it("변경이 있어 취소하면 템플릿 목록으로도 가지 않는다", async () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue("")

    await leaveEditor(true, async () => false, "나갈까요?")

    expect(navigate).not.toHaveBeenCalled()
  })
})
