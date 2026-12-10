// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import type { AddonChoice } from "@/lib/utils/addon-lines"
import AddonSelect from "./addon-select"

const choice = (
  variantId: string,
  label: string,
  amount: number,
  soldOut = false,
  membersOnly = false
) =>
  ({
    variantId,
    label,
    soldOut,
    membersOnly,
    variant: {
      id: variantId,
      calculated_price: {
        calculated_amount: amount,
        original_amount: amount,
        currency_code: "krw",
      },
    },
  }) as unknown as AddonChoice

const choices = [
  choice("a1", "보관 케이스", 3000),
  choice("a2", "리필 팁", 2000, true),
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

function render(props: Partial<Parameters<typeof AddonSelect>[0]> = {}) {
  const onToggle = vi.fn()
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
        <AddonSelect
          choices={choices}
          selectedIds={[]}
          onToggle={onToggle}
          {...props}
        />
      </NextIntlClientProvider>
    )
  )

  return onToggle
}

const boxes = () =>
  container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')

describe("AddonSelect", () => {
  it("renders nothing without choices", () => {
    render({ choices: [] })

    expect(container.innerHTML).toBe("")
  })

  it("lists each choice with its label and price under the title", () => {
    render()

    expect(container.textContent).toContain("선택 옵션")
    expect(container.textContent).toContain("보관 케이스")
    expect(container.textContent).toContain("3,000원")
  })

  it("marks a sold-out choice and disables it", () => {
    render()

    expect(container.textContent).toContain("품절")
    expect(container.textContent).not.toContain("2,000원")
    expect(boxes()[1].disabled).toBe(true)
  })

  it("marks a members-only choice for a non-member and disables it", () => {
    render({ choices: [choice("a3", "멤버십 리필", 4000, false, true)] })

    expect(container.textContent).toContain("멤버십 전용")
    expect(container.textContent).not.toContain("4,000원")
    expect(boxes()[0].disabled).toBe(true)
  })

  it("reports checking and unchecking", () => {
    const onToggle = render()
    act(() => boxes()[0].click())

    expect(onToggle).toHaveBeenCalledWith(choices[0], true)

    const onToggleChecked = render({ selectedIds: ["a1"] })
    act(() => boxes()[0].click())

    expect(onToggleChecked).toHaveBeenCalledWith(choices[0], false)
  })
})
