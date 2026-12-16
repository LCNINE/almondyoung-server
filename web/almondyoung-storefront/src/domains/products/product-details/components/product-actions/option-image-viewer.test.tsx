// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import OptionImageViewer, { type OptionImageSlide } from "./option-image-viewer"

const slides: OptionImageSlide[] = [
  { value: "블랙", imageFileId: "f-black", stock: { kind: "count", n: 23 } },
  { value: "핑크", imageFileId: "f-pink", stock: { kind: "soldOut" } },
  { value: "화이트", imageFileId: "f-white", stock: { kind: "low", n: 3 } },
]

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(props: Partial<Parameters<typeof OptionImageViewer>[0]> = {}) {
  const onChoose = vi.fn()
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
        <OptionImageViewer
          open
          onOpenChange={() => {}}
          slides={slides}
          startValue="블랙"
          onChoose={onChoose}
          variant="dialog"
          {...props}
        />
      </NextIntlClientProvider>
    )
  )

  return onChoose
}

const q = <T extends HTMLElement>(testId: string) =>
  document.body.querySelector<T>(`[data-testid="${testId}"]`)
const currentValue = () => q("viewer-value")?.textContent
const click = (testId: string) => act(() => q(testId)?.click())

describe("OptionImageViewer", () => {
  it("starts at the clicked value", () => {
    render({ startValue: "화이트" })

    expect(currentValue()).toBe("화이트")
    expect(q("viewer-counter")?.textContent).toBe("3 / 3")
  })

  it("next from last goes to first", () => {
    render({ startValue: "화이트" })
    click("viewer-next")

    expect(currentValue()).toBe("블랙")
  })

  it("prev from first goes to last", () => {
    render()
    click("viewer-prev")

    expect(currentValue()).toBe("화이트")
  })

  it("ArrowRight key moves next", () => {
    render()
    act(() => {
      q("viewer-stage")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      )
    })

    expect(currentValue()).toBe("핑크")
  })

  it("swipe left moves next", () => {
    render()
    const stage = q("viewer-stage")
    act(() => {
      stage?.dispatchEvent(
        Object.assign(new Event("touchstart", { bubbles: true }), {
          touches: [{ clientX: 200 }],
        })
      )
      stage?.dispatchEvent(
        Object.assign(new Event("touchend", { bubbles: true }), {
          changedTouches: [{ clientX: 100 }],
        })
      )
    })

    expect(currentValue()).toBe("핑크")
  })

  it("re-rendering with a rebuilt slides array keeps the current slide", () => {
    render()
    click("viewer-next")
    render({ slides: [...slides] })

    expect(currentValue()).toBe("핑크")
  })

  it("single slide hides prev/next and dots", () => {
    render({ slides: [slides[0]] })

    expect(q("viewer-prev")).toBeNull()
    expect(q("viewer-next")).toBeNull()
    expect(q("viewer-dots")).toBeNull()
    expect(q("viewer-counter")).toBeNull()
  })

  it("sold-out slide disables choose button with 품절", () => {
    render({ startValue: "핑크" })
    const choose = q<HTMLButtonElement>("viewer-choose")

    expect(choose?.disabled).toBe(true)
    expect(choose?.textContent).toBe("품절")
  })

  it("choose calls onChoose with value", () => {
    const onChoose = render({ startValue: "화이트" })
    click("viewer-choose")

    expect(onChoose).toHaveBeenCalledWith("화이트")
  })
})
