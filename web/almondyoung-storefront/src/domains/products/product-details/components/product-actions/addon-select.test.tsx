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
  price: number,
  overrides: Partial<AddonChoice> = {}
): AddonChoice =>
  ({
    variantId,
    label,
    soldOut: false,
    membersOnly: false,
    thumbnail: `https://cdn.example.com/${variantId}.jpg`,
    href: `/kr/products/${variantId}`,
    price,
    originalPrice: null,
    membership: null,
    variant: { id: variantId },
    ...overrides,
  }) as AddonChoice

const choices = [
  choice("a1", "보관 케이스", 3000),
  choice("a2", "리필 팁", 2000, { soldOut: true }),
]

const many = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    choice(`m${i + 1}`, `추가 ${i + 1}`, 1000)
  )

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

const rows = () => container.querySelectorAll("li")

const header = () =>
  container.querySelector<HTMLButtonElement>("button[aria-expanded]")

const buttonByText = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text)
  )

describe("AddonSelect", () => {
  it("renders nothing without choices", () => {
    render({ choices: [] })

    expect(container.innerHTML).toBe("")
  })

  it("lists each choice with its label and price under the title", () => {
    render()

    expect(container.textContent).toContain("선택 옵션")
    expect(container.textContent).toContain(
      "추가로 구매를 원하시면 선택하세요."
    )
    expect(container.textContent).toContain("보관 케이스")
    expect(container.textContent).toContain("3,000원")
  })

  it("collapses the list when the header is pressed", () => {
    render()

    expect(header()?.getAttribute("aria-expanded")).toBe("true")
    expect(rows()).toHaveLength(2)

    act(() => header()?.click())

    expect(header()?.getAttribute("aria-expanded")).toBe("false")
    expect(rows()).toHaveLength(0)
  })

  it("shows five rows and reveals the rest with the more button", () => {
    render({ choices: many(6) })

    expect(rows()).toHaveLength(5)

    const more = buttonByText("선택 옵션 1개 더 보기")
    expect(more).toBeDefined()

    act(() => more?.click())

    expect(rows()).toHaveLength(6)
    expect(buttonByText("더 보기")).toBeUndefined()
  })

  it("has no more button with exactly five choices", () => {
    render({ choices: many(5) })

    expect(rows()).toHaveLength(5)
    expect(buttonByText("더 보기")).toBeUndefined()
  })

  it("opens the product detail in a new tab from the photo", () => {
    render()

    const link = container.querySelector<HTMLAnchorElement>(
      'a[aria-label="보관 케이스 상세 새 탭에서 보기"]'
    )
    expect(link?.getAttribute("href")).toBe("/kr/products/a1")
    expect(link?.getAttribute("target")).toBe("_blank")
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer")
  })

  it("does not link the photo of an add-on-only product", () => {
    render({ choices: [choice("a1", "보관 케이스", 3000, { href: null })] })

    expect(container.querySelector("a")).toBeNull()
  })

  it("shows an empty photo box without a thumbnail", () => {
    render({
      choices: [choice("a1", "보관 케이스", 3000, { thumbnail: null })],
    })

    expect(container.querySelector("img")).toBeNull()
    expect(
      container.querySelector('[data-testid="addon-thumbnail"]')
    ).not.toBeNull()
  })

  it("marks a sold-out choice on the photo only and disables it", () => {
    render()

    const soldOutRow = rows()[1]
    const thumb = soldOutRow.querySelector('[data-testid="addon-thumbnail"]')
    const label = soldOutRow.querySelector("label")

    expect(thumb?.textContent).toBe("품절")
    expect(label?.textContent).not.toContain("품절")
    expect(boxes()[1].disabled).toBe(true)
  })

  it("strikes through the original price", () => {
    render({
      choices: [choice("a1", "보관 케이스", 3000, { originalPrice: 4000 })],
    })

    expect(container.querySelector(".line-through")?.textContent).toBe(
      "4,000원"
    )
  })

  it("shows the membership price for non-members", () => {
    render({
      choices: [
        choice("a1", "보관 케이스", 12000, {
          membership: { kind: "price", price: 9600 },
        }),
      ],
    })

    expect(container.textContent).toContain("멤버십할인가9,600원")
  })

  it("hides the membership price of a members-only-price product", () => {
    render({
      choices: [
        choice("a1", "보관 케이스", 12000, { membership: { kind: "hidden" } }),
      ],
    })

    expect(container.textContent).toContain("멤버십할인가멤버십 회원 공개")
  })

  it("marks a members-only choice for a non-member and disables it", () => {
    render({
      choices: [
        choice("a3", "멤버십 리필", 4000, {
          membersOnly: true,
          membership: { kind: "membersOnly" },
        }),
      ],
    })

    expect(container.textContent).toContain("멤버십 전용")
    expect(container.textContent).not.toContain("멤버십할인가")
    expect(boxes()[0].disabled).toBe(true)
  })

  it("checks when the name is pressed", () => {
    const onToggle = render()
    const name = Array.from(container.querySelectorAll("label span")).find(
      (el) => el.textContent === "보관 케이스"
    ) as HTMLElement

    act(() => name.click())

    expect(onToggle).toHaveBeenCalledWith(choices[0], true)
  })

  it("reports checking and unchecking", () => {
    const onToggle = render()
    act(() => boxes()[0].click())

    expect(onToggle).toHaveBeenCalledWith(choices[0], true)

    const onToggleChecked = render({ selectedIds: ["a1"] })
    act(() => boxes()[0].click())

    expect(onToggleChecked).toHaveBeenCalledWith(choices[0], false)
  })

  it("keeps each instance's labels bound to its own checkboxes", () => {
    const pcToggle = vi.fn()
    const mobileToggle = vi.fn()
    act(() =>
      root.render(
        <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
          <div data-testid="pc">
            <AddonSelect
              choices={choices}
              selectedIds={[]}
              onToggle={pcToggle}
            />
          </div>
          <div data-testid="mobile">
            <AddonSelect
              choices={choices}
              selectedIds={[]}
              onToggle={mobileToggle}
            />
          </div>
        </NextIntlClientProvider>
      )
    )

    const ids = Array.from(boxes()).map((box) => box.id)
    expect(new Set(ids).size).toBe(ids.length)

    for (const testId of ["pc", "mobile"]) {
      const scope = container.querySelector(`[data-testid="${testId}"]`)!
      const box = scope.querySelector<HTMLButtonElement>('[role="checkbox"]')!
      const label = scope.querySelector<HTMLLabelElement>("label")!

      expect(label.htmlFor).toBe(box.id)
      expect(box.labels?.[0]?.textContent).toContain("보관 케이스")
    }

    const mobileLabel = container
      .querySelector('[data-testid="mobile"]')!
      .querySelector<HTMLLabelElement>("label")!
    act(() => mobileLabel.click())

    expect(mobileToggle).toHaveBeenCalledWith(choices[0], true)
    expect(pcToggle).not.toHaveBeenCalled()
  })

  describe("남은 재고", () => {
    const stock = (n: number) =>
      ({
        id: "v",
        manage_inventory: true,
        allow_backorder: false,
        inventory_quantity: n,
      }) as AddonChoice["variant"]

    it("addon row shows 재고 23", () => {
      render({
        choices: [choice("a1", "보관 케이스", 3000, { variant: stock(23) })],
      })

      expect(rows()[0].querySelector("[data-stock]")?.textContent).toBe(
        "재고 23"
      )
    })

    it("addon row shows red 3개 남음", () => {
      render({
        choices: [choice("a1", "보관 케이스", 3000, { variant: stock(3) })],
      })
      const low = rows()[0].querySelector('[data-stock="low"]')

      expect(low?.textContent).toBe("3개 남음")
      expect(low?.className).toContain("text-red-500")
    })

    it("unlimited addon shows 재고 많이 남아있어요", () => {
      render({
        choices: [
          choice("a1", "보관 케이스", 3000, {
            variant: {
              id: "v",
              manage_inventory: false,
              metadata: { unlimitedStock: true },
            } as unknown as AddonChoice["variant"],
          }),
        ],
      })

      expect(rows()[0].querySelector("[data-stock]")?.textContent).toBe(
        "재고 많이 남아있어요"
      )
    })

    it("sold out addon keeps only the photo band", () => {
      render({
        choices: [
          choice("a1", "보관 케이스", 3000, {
            soldOut: true,
            variant: stock(0),
          }),
        ],
      })

      expect(rows()[0].querySelector("[data-stock]")).toBeNull()
    })
  })
})
