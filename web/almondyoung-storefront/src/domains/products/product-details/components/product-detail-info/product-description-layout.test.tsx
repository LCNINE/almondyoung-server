import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    loading,
  }: {
    src: string
    alt: string
    loading: string
  }) => createElement("img", { src, alt, loading }),
}))

import { ProductDescriptionLayout } from "./product-description-layout"
import { ProductDescriptionMarkdown } from "./product-description-markdown"

const photo = (n: number, alt: string) =>
  `::product-image{fileId="018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}" alt="${alt}"}`

const render = (markdown: string) =>
  renderToStaticMarkup(
    createElement(ProductDescriptionLayout, {
      markdown,
      imageAltFallback: "상품명",
    })
  )

const DESCRIPTION = [
  "# 솔모 없이 **한 올씩**",
  "",
  photo(1, ""),
  "",
  "## 이런 점이 좋아요",
  "- **[가벼워요](https://example.com)** 오래 써도 편해요",
  "",
  "## 색상",
  photo(2, "핑크"),
  photo(3, ""),
  photo(4, "블랙"),
  "",
  "## 사용 방법",
  "1. 가볍게 대 주세요.",
  "",
  "## 사용 시 주의사항",
  "- 눈에 닿지 않게 써 주세요.",
  "",
  "## 자주 묻는 질문",
  "**Q. 구부려도 되나요?**",
  "A. 네, 돼요.",
  "",
  "#브러쉬 #속눈썹 #펌",
].join("\n")

describe("product description layout", () => {
  it("renders folded text on the server without opening it", () => {
    const html = render(DESCRIPTION)

    expect(html).toContain("가볍게 대 주세요.")
    expect(html).toContain("눈에 닿지 않게 써 주세요.")
    expect(html).toContain("<span>Q. 구부려도 되나요?</span>")
    expect(html).toContain("A. 네, 돼요.")
    expect(html).not.toMatch(/<details[^>]* open/)
  })

  it("keeps heading levels and inline marks", () => {
    const html = render(DESCRIPTION)

    expect(html).toContain(
      '<h1>솔모 없이 <strong class="pd-emphasis">한 올씩</strong></h1>'
    )
    expect(html).toContain("<summary><h2>사용 방법</h2></summary>")
    expect(html).toContain('<a href="https://example.com">가벼워요</a>')
  })

  it("loads only the hero photo eagerly and labels photos that have an alt", () => {
    const html = render(DESCRIPTION)

    expect(html.match(/loading="eager"/g)).toHaveLength(1)
    expect(html.match(/loading="lazy"/g)).toHaveLength(3)
    expect(html.match(/<figcaption/g)).toHaveLength(2)
    expect(html).toContain('alt="상품명"')
  })

  it("keeps hashtags after the folded sections", () => {
    const html = render(DESCRIPTION)

    expect(html.lastIndexOf("#브러쉬")).toBeGreaterThan(
      html.lastIndexOf("</details>")
    )
  })

  it.each([
    "안녕하세요.\n\n## 소개\n- 하나\n\n## 사용 시 주의사항\n- 둘",
    "## 규격\n| 가 | 나 |\n| --- | --- |\n| 다 | 라 |\n\n#가 #나 #다",
    `${photo(1, "")}\n\n**Q. 되나요?**\nA. 네.\n\n::product-image{fileId="x"}`,
  ])("renders text without a title exactly as before", (markdown) => {
    const html = render(markdown)

    expect(html).toBe(
      renderToStaticMarkup(
        createElement(ProductDescriptionMarkdown, {
          markdown,
          imageAltFallback: "상품명",
        })
      )
    )
    expect(html).toMatch(/^<div class="pd-markdown prose max-w-none">/)
    expect(html).not.toContain("pd-part")
  })
})
