// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { PrintColorPicker } from "./color-picker"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const openPicker = async (inSheet: boolean) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("innerWidth", 667)
  vi.stubGlobal("innerHeight", 375)
  const host = document.createElement("div")
  if (inSheet) host.dataset.testid = "mobile-sheet"
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <PrintColorPicker label="색" value="#000000" onApply={vi.fn()} />
    )
  )
  vi.spyOn(
    host.querySelector("button")!,
    "getBoundingClientRect"
  ).mockReturnValue(new DOMRect(16, 200, 200, 40))
  await act(async () => host.querySelector("button")!.click())
  cleanups.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

it("가로로 눕힌 폰 시트에서는 색 팝업이 화면 안에 들어오고 안에서 스크롤된다", async () => {
  const dialog = await openPicker(true)
  const top = parseFloat(dialog.style.top)
  const maxHeight = parseFloat(dialog.style.maxHeight)

  expect(top).toBeGreaterThanOrEqual(0)
  expect(top + maxHeight).toBeLessThanOrEqual(375)
  expect(dialog.className).toContain("overflow-y-auto")
  expect(dialog.className).toContain("[&_input]:text-base")
})

it("PC 에서는 색 팝업 위치와 높이를 그대로 둔다", async () => {
  const dialog = await openPicker(false)

  expect(dialog.style.top).toBe("66px")
  expect(dialog.style.maxHeight).toBe("")
  expect(dialog.className).not.toContain("overflow-y-auto")
  expect(dialog.className).not.toContain("text-base")
})
