// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, expect, it, vi } from "vitest"
import { PopupImage } from "./popup-image"

vi.mock("@/lib/utils/get-thumbnail-url", () => ({
  getThumbnailUrl: (id: string) =>
    `https://file.example.com/files/public/${id}`,
}))

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true))

function render() {
  const host = document.createElement("div")
  act(() =>
    createRoot(host).render(<PopupImage fileId="f1" alt="공지" width={400} />)
  )
  return host.querySelector("img")!
}

it("원본이 아니라 팝업 폭에 맞춘 최적화 이미지를 받는다", () => {
  const img = render()

  expect(img.getAttribute("src")).toContain("/_next/image?url=")
  expect(img.getAttribute("srcset")).toContain("/_next/image?url=")
  expect(img.getAttribute("sizes")).toContain("400px")
})

it("최적화할 수 없는 파일이면 원본으로 다시 그린다", () => {
  const img = render()

  act(() => {
    img.dispatchEvent(new Event("error"))
  })

  expect(img.getAttribute("src")).toBe(
    "https://file.example.com/files/public/f1"
  )
})
