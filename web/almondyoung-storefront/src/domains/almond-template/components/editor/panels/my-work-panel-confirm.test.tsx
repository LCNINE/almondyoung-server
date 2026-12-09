// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { MyWorkPanel } from "./my-work-panel"

vi.mock("server-only", () => ({}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { title?: string }) =>
    values?.title ? `${key}:${values.title}` : key,
}))
vi.mock("../../saved-thumbnail", () => ({ SavedThumbnail: () => null }))

let root: Root
let host: HTMLDivElement
const confirm = vi.fn(async (_message: string) => true)
const loadNamed = vi.fn()
const deleteNamed = vi.fn()

const mount = async (dirty: boolean) => {
  await act(async () =>
    root.render(
      <MyWorkPanel
        editor={
          {
            mode: "customer",
            compact: true,
            savedItems: [
              { id: "a", title: "시안", updatedAt: "2026-12-01T00:00:00Z" },
            ],
            savedId: "",
            refreshSaved: vi.fn(),
            loadNamed,
            deleteNamed,
            togglePublished: vi.fn(),
            storagePending: false,
            dirty,
            confirm,
          } as unknown as AlmondEditor
        }
      />
    )
  )
}

const click = async (find: (b: HTMLButtonElement) => boolean) =>
  act(async () => {
    Array.from(host.querySelectorAll("button")).find(find)?.click()
  })
const openCard = () =>
  click((b) => b.textContent?.includes("편집하기") ?? false)
const openDelete = async () => {
  await click((b) => b.getAttribute("aria-label") === "추가 작업")
  await click((b) => b.textContent?.trim() === "삭제")
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  confirm.mockReset().mockResolvedValue(true)
  loadNamed.mockReset()
  deleteNamed.mockReset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe("내 작업 확인창", () => {
  it("저장하지 않은 변경이 있고 취소하면 다른 디자인을 열지 않는다", async () => {
    confirm.mockResolvedValue(false)
    await mount(true)
    await openCard()

    expect(confirm).toHaveBeenCalledWith("confirm.openOther")
    expect(loadNamed).not.toHaveBeenCalled()
  })

  it("확인하면 연다", async () => {
    await mount(true)
    await openCard()

    expect(loadNamed).toHaveBeenCalledTimes(1)
  })

  it("변경이 없으면 묻지 않고 연다", async () => {
    await mount(false)
    await openCard()

    expect(confirm).not.toHaveBeenCalled()
    expect(loadNamed).toHaveBeenCalledTimes(1)
  })

  it("삭제를 취소하면 지우지 않는다", async () => {
    confirm.mockResolvedValue(false)
    await mount(false)
    await openDelete()

    expect(confirm).toHaveBeenCalledWith("confirm.delete:시안")
    expect(deleteNamed).not.toHaveBeenCalled()
  })

  it("삭제를 확인하면 지운다", async () => {
    await mount(false)
    await openDelete()

    expect(deleteNamed).toHaveBeenCalledTimes(1)
  })
})
