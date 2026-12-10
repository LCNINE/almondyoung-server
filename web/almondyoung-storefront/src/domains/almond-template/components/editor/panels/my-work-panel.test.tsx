import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { MyWorkPanel } from "./my-work-panel"

vi.mock("server-only", () => ({}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("../../saved-thumbnail", () => ({ SavedThumbnail: () => null }))

const render = (compact: boolean) =>
  renderToStaticMarkup(
    createElement(MyWorkPanel, {
      editor: {
        mode: "customer",
        compact,
        savedItems: [
          { id: "a", title: "시안", updatedAt: "2026-12-01T00:00:00Z" },
        ],
        savedId: "",
        refreshSaved: vi.fn(),
        loadNamed: vi.fn(),
        deleteNamed: vi.fn(),
        togglePublished: vi.fn(),
        storagePending: false,
        dirty: false,
        confirm: vi.fn(),
      } as unknown as AlmondEditor,
    })
  )

it("폰 배치에서만 내 작업 카드의 편집하기 버튼이 늘 보인다", () => {
  const phone = render(true)
  const pc = render(false)

  expect(phone).toContain('justify-center flex"')
  expect(phone).not.toContain("hidden group-hover/card:flex")
  expect(pc).toContain("hidden group-hover/card:flex")
  expect(pc).not.toContain("hover:none")
})
