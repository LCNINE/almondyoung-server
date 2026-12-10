// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MyAlmondDesigns } from "./my-designs"

const listSaved = vi.fn()
const listTemplates = vi.fn()
const deleteSaved = vi.fn()

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode
    href: string
  }) => <a href={href}>{children}</a>,
}))
vi.mock("@/lib/api/ugc/almond-saved-designs", () => ({
  listMyAlmondSavedDesigns: (...args: unknown[]) => listSaved(...args),
  deleteMyAlmondSavedDesign: (...args: unknown[]) => deleteSaved(...args),
}))
vi.mock("@/lib/api/ugc/almond-templates", () => ({
  listAlmondTemplates: () => listTemplates(),
}))
vi.mock("./saved-thumbnail", () => ({ SavedThumbnail: () => null }))

const PUBLISHED = "11111111-1111-1111-1111-111111111111"

const saved = {
  id: "s1",
  title: "내 시안",
  productId: PUBLISHED,
  size: "600x900",
  updatedAt: "2026-12-09T00:00:00Z",
}

const mount = async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<MyAlmondDesigns />))
  await act(async () => {})
  cleanups.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  return host
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllGlobals()
})

describe("MyAlmondDesigns", () => {
  beforeEach(() => {
    listSaved.mockReset().mockResolvedValue([saved])
    listTemplates.mockReset()
  })

  it("게시해서 만든 상품의 내 디자인에도 상품 이름이 나온다", async () => {
    listTemplates.mockResolvedValue([
      {
        id: "t1",
        productId: PUBLISHED,
        kind: "window",
        title: "입간판",
        size: "600x900",
      },
    ])
    const host = await mount()

    expect(host.textContent).toContain("입간판 · 600×900mm")
  })

  it("템플릿 목록을 못 불러와도 크기는 보인다", async () => {
    listTemplates.mockRejectedValue(new Error("down"))
    const host = await mount()

    expect(host.textContent).toContain("600×900mm")
  })

  describe("삭제", () => {
    const press = async (label: string) =>
      act(async () =>
        Array.from(document.body.querySelectorAll("button"))
          .find((b) => b.textContent === label)
          ?.click()
      )

    beforeEach(() => {
      deleteSaved.mockReset().mockResolvedValue(undefined)
      listTemplates.mockResolvedValue([])
    })

    it("삭제를 누르면 편집기 확인창이 뜨고 취소하면 아무 일도 없다", async () => {
      const host = await mount()
      await press("delete")

      expect(document.body.textContent).toContain("deleteConfirm")

      await press("cancel")

      expect(deleteSaved).not.toHaveBeenCalled()
      expect(host.textContent).toContain("내 시안")
    })

    it("확인하면 지운다", async () => {
      const host = await mount()
      await press("delete")
      await press("ok")

      expect(deleteSaved).toHaveBeenCalledWith("s1")
      expect(host.textContent).not.toContain("내 시안")
    })
  })
})
