// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import ko from "@/i18n/messages/ko/almondEditor.json"
import checkoutKo from "@/i18n/messages/ko/checkout.json"

vi.mock("next-intl", () => {
  const dig = (obj: unknown, path: string) =>
    path
      .split(".")
      .reduce<unknown>(
        (o, k) => (o as Record<string, unknown> | undefined)?.[k],
        obj
      )

  return {
    useTranslations: (ns: string) => (key: string) => {
      const root = ns.startsWith("checkout") ? checkoutKo : ko
      const sub = ns.includes(".") ? ns.slice(ns.indexOf(".") + 1) : ""
      const found = dig(root, [sub, key].filter(Boolean).join("."))

      return typeof found === "string" ? found : `${ns}.${key}`
    },
  }
})

import { RemakeConditions } from "./remake-conditions"
import { CustomOrderNotice } from "./custom-order-notice"
import { HelpDialog } from "./editor/dialogs/help-dialog"
import type { AlmondEditor } from "../hooks/use-almond-editor"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KO_LINES = [
  "- 저해상도 이미지는 인쇄 품질이 떨어집니다.",
  "- 같은 데이터라도 인쇄할 때마다 색상 차이가 생길 수 있습니다.",
  "- 편집 화면과 실제 인쇄물은 다를 수 있으니 미리보기로 꼼꼼히 확인하세요. 확인하지 않고 주문한 경우 재작업·환불이 어렵습니다.",
  "- 주문 제작 상품이라 단순 변심에 의한 교환·환불이 불가합니다.",
  "- 인쇄 제작이 시작되면 주문을 취소할 수 없습니다. 같은 주문의 다른 상품은 따로 취소할 수 있습니다.",
  "- 인쇄 불량은 받으신 날부터 5일 안에 사진과 함께 고객센터로 문의해 주세요. 확인되면 재제작해 드리며, 받으신 인쇄물은 모두 돌려보내 주셔야 합니다.",
  "- 색상 차이 10% 미만, RGB 색상, 저해상도 이미지 등 파일로 인한 문제는 불량으로 보지 않습니다. 파일을 고쳐 다시 제작하면 제작비의 50%가 추가됩니다.",
  "- 환불은 재제작이 어렵거나 배송 사고, 출고 지연(5영업일 이상)일 때만 가능합니다.",
]

const paragraphs = (html: string) =>
  Array.from(html.matchAll(/<p[^>]*>(.*?)<\/p>/g), (m) =>
    m[1].replace(/<[^>]+>/g, "")
  )

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  document.body.innerHTML = ""
})

describe("remake conditions", () => {
  it("renders all eight condition lines with the original Korean wording", () => {
    const html = renderToStaticMarkup(createElement(RemakeConditions))

    expect(paragraphs(html)).toEqual(KO_LINES)
  })

  it("keeps the help dialog wording unchanged", () => {
    const html = renderToStaticMarkup(
      createElement(HelpDialog, {
        editor: {
          setHelpOpen: vi.fn(),
          helpTab: "print",
          setHelpTab: vi.fn(),
          spec: { label: "명함", minImageDpi: 300, fileScale: 1, safetyMm: 3, bleedMm: 0 },
          mode: "designer",
          compact: false,
        } as unknown as AlmondEditor,
      })
    )
    const lines = paragraphs(html)
    const start = lines.indexOf(KO_LINES[0])

    expect(start).toBeGreaterThanOrEqual(0)
    expect(lines.slice(start, start + KO_LINES.length)).toEqual(KO_LINES)
  })

  it("shows the conditions after pressing the button next to the agreement", () => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    const onAgreeChange = vi.fn()
    act(() =>
      root!.render(
        createElement(CustomOrderNotice, {
          withAgreement: true,
          agreed: false,
          onAgreeChange,
        })
      )
    )

    expect(document.body.textContent).not.toContain(KO_LINES[3])

    const button = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("조건 보기")
    )
    expect(button).toBeTruthy()
    act(() => button!.click())

    const shown = Array.from(document.querySelectorAll("p")).map(
      (p) => p.textContent
    )
    const start = shown.indexOf(KO_LINES[0])

    expect(start).toBeGreaterThanOrEqual(0)
    expect(shown.slice(start, start + KO_LINES.length)).toEqual(KO_LINES)
    expect(onAgreeChange).not.toHaveBeenCalled()
  })

  it("has no conditions button without the agreement", () => {
    const html = renderToStaticMarkup(createElement(CustomOrderNotice))

    expect(html).not.toContain("조건 보기")
    expect(html).not.toContain("remakeConditions.view")
  })
})
