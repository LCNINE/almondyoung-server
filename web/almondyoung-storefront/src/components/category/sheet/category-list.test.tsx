// @vitest-environment jsdom

import type { StoreProductCategoryTree } from "@/lib/types/medusa-category"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CategoryList } from "./category-list"

vi.mock("./category-section", () => ({
  CategorySection: ({ category }: { category: { id: string } }) => (
    <section data-section-id={category.id} />
  ),
}))

const categories = [
  { id: "a", name: "가" },
  { id: "b", name: "나" },
] as StoreProductCategoryTree[]

type Observed = {
  targets: Element[]
  notify: (entries: { target: Element; isIntersecting: boolean }[]) => void
}

let container: HTMLDivElement
let root: Root
let observers: Observed[]

const renderList = () =>
  act(() =>
    root.render(<CategoryList categories={categories} onNavigate={() => {}} />)
  )

const activeTab = () => container.querySelector("[data-tab-id].font-bold")

beforeEach(() => {
  observers = []
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      targets: Element[] = []
      constructor(public notify: Observed["notify"]) {
        observers.push(this)
      }
      observe(target: Element) {
        this.targets.push(target)
      }
      disconnect() {
        this.targets = []
      }
    }
  )
  Element.prototype.scrollIntoView = vi.fn()

  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("CategoryList", () => {
  it("첫 화면에는 목록을 그리지 않아 메뉴 창이 먼저 뜬다", () => {
    const firstPaint = renderToString(
      <CategoryList categories={categories} onNavigate={() => {}} />
    )

    expect(firstPaint).not.toContain("data-section-id")
    expect(firstPaint).not.toContain("data-tab-id")
  })

  it("이어서 모든 대분류와 탭을 그리고 첫 탭을 켠다", async () => {
    await renderList()

    expect(container.querySelectorAll("[data-section-id]")).toHaveLength(2)
    expect(container.querySelectorAll("[data-tab-id]")).toHaveLength(2)
    expect(activeTab()?.textContent).toBe("가")
  })

  it("닫았다 다시 열어도 스크롤한 구역의 탭이 켜진다", async () => {
    await renderList()
    act(() => root.render(null))
    await renderList()

    const observer = observers.at(-1)!
    const target = container.querySelector('[data-section-id="b"]')!
    expect(observer.targets).toContain(target)

    act(() => observer.notify([{ target, isIntersecting: true }]))
    expect(activeTab()?.textContent).toBe("나")
  })
})
