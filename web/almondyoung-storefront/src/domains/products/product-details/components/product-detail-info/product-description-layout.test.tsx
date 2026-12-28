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

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: { children: string }) =>
    createElement("span", null, children),
}))
vi.mock("@/lib/utils/get-thumbnail-url", () => ({
  getThumbnailUrl: (fileId: string) => `https://files.test/${fileId}`,
}))

import {
  LAYOUT_FIXTURES,
  photo,
  PRIMARY_FIXTURES,
  UNCHANGED_FIXTURES,
} from "@packages/product-description/testing/fixtures"
import { comparePreservation } from "@packages/product-description/testing/preservation"
import { ProductDescriptionLayout } from "./product-description-layout"
import { ProductDescriptionMarkdown } from "./product-description-markdown"

const LEGACY_HTML: Record<string, string> = {
  "제목 없이 시작하는 글":
    '<div class="pd-markdown prose max-w-none"><p>안녕하세요.</p>\n<h2>소개</h2>\n<ul>\n<li>하나</li>\n<li>둘</li>\n</ul>\n<h2 class="pd-caution">사용 시 주의사항</h2>\n<ul>\n<li>셋</li>\n</ul></div>',
  "표와 해시태그":
    '<div class="pd-markdown prose max-w-none"><h2>규격</h2>\n<table><thead><tr><th>가</th><th>나</th></tr></thead><tbody><tr><td>다</td><td>라</td></tr></tbody></table>\n<p><a href="https://a.example">링크</a> &lt;b&gt;굵게&lt;/b&gt;</p>\n<div class="not-prose mt-6 flex flex-wrap gap-1.5"><span>#가</span><span>#나</span><span>#다</span></div></div>',
  "사진과 질문과 깨진 사진":
    '<div class="pd-markdown prose max-w-none"><img src="https://files.test/018f70fb-8a0f-7d44-9f1b-4d6f563a0001" alt="상품명" loading="lazy"/>\n<p><strong>Q. 되나요?</strong>\nA. 네.</p>\n\n<h1>뒤에 오는 제목</h1></div>',
  "밑줄로 쓴 제목":
    '<div class="pd-markdown prose max-w-none"><h1>제목이에요</h1>\n<h2>소개</h2>\n<p>글이에요.</p>\n<h3>특징</h3>\n<ul>\n<li>하나</li>\n</ul></div>',
  "밑줄로 쓴 해시태그 제목":
    '<div class="pd-markdown prose max-w-none"><h1>#제목이에요</h1>\n<h2>소개</h2>\n<p>글이에요.</p></div>',
}

const render = (markdown: string, primaryImage?: string) =>
  renderToStaticMarkup(
    createElement(ProductDescriptionLayout, {
      markdown,
      imageAltFallback: "상품명",
      primaryImage,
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
    expect(html).toContain("<strong>Q. 구부려도 되나요?</strong>")
    expect(html).toContain("A. 네, 돼요.")
    expect(html).not.toMatch(/<details[^>]* open/)
  })

  it("keeps heading levels and inline marks", () => {
    const html = render(DESCRIPTION)

    expect(html).toContain("<h1>솔모 없이 <strong>한 올씩</strong></h1>")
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

  it.each(UNCHANGED_FIXTURES)("draws as before: $name", (fixture) => {
    expect(render(fixture.markdown)).toBe(LEGACY_HTML[fixture.name])
  })

  it.each(LAYOUT_FIXTURES)(
    "moves only folded sections and keeps everything: $name",
    ({ markdown }) => {
      const current = renderToStaticMarkup(
        createElement(ProductDescriptionMarkdown, {
          markdown,
          imageAltFallback: "상품명",
        })
      )
      const html = render(markdown)
      const { expected, actual } = comparePreservation(current, html)

      expect(html).toContain('<div class="pd-layout">')
      expect(actual).toEqual(expected)
    }
  )

  it.each([...LAYOUT_FIXTURES, ...UNCHANGED_FIXTURES])(
    "adds the primary photo once and keeps the text: $name",
    ({ markdown }) => {
      const primary = "018f70fb-8a0f-7d44-9f1b-4d6f563a0009"
      const token = `img https://files.test/${primary}`
      const html = render(markdown, primary)
      const plain = renderToStaticMarkup(
        createElement(ProductDescriptionMarkdown, {
          markdown,
          imageAltFallback: "상품명",
        })
      )
      const { expected, actual } = comparePreservation(plain, html)

      expect(actual.filter((entry) => entry === token)).toHaveLength(1)
      expect(html).toContain('loading="eager"')
      expect(actual.filter((entry) => entry !== token)).toEqual(expected)
    }
  )

  it.each(PRIMARY_FIXTURES)("$name", ({ markdown, shown }) => {
    const html = render(markdown, "018f70fb-8a0f-7d44-9f1b-4d6f563a0001")
    const drawn = html.match(
      /<img src="https:[^"]*018f70fb-8a0f-7d44-9f1b-4d6f563a0001/g
    )

    expect(drawn).toHaveLength(shown)

    for (const text of markdown.match(/소개( 하나| 둘)?|사진 옆 글|끝/g) ?? []) {
      expect(html).toContain(text)
    }
  })

  it.each([
    "https://file.almondyoung.com/files/public/018f70fb-8a0f-7d44-9f1b-4d6f563a0001",
    "https://file.almondyoung-next.com/files/018f70fb-8a0f-7d44-9f1b-4d6f563a0001",
    "//file.almondyoung.com:443/files/public/018f70fb-8a0f-7d44-9f1b-4d6f563a0001",
  ])("draws our file by its id: %s", (address) => {
    const drawn =
      'src="https://files.test/018f70fb-8a0f-7d44-9f1b-4d6f563a0001"'

    expect(render(`글\n\n![병](${address})`)).toContain(drawn)
    expect(render("글", address)).toContain(drawn)
  })

  it("does not turn an outside address into one of our files", () => {
    const address =
      "https://image.example/files/public/018f70fb-8a0f-7d44-9f1b-4d6f563a0001"

    expect(render(`글\n\n![병](${address})`)).toContain(`src="${address}"`)
    expect(render("글", address)).toContain(`src="${address}"`)
  })

  it("does not repeat the primary photo when the text begins with it", () => {
    const primary = "018f70fb-8a0f-7d44-9f1b-4d6f563a0001"

    expect(render(DESCRIPTION, primary)).toBe(render(DESCRIPTION))
  })
})
