// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HttpTypes } from "@medusajs/types"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import OptionSelect from "./option-select"

const option = {
  id: "opt_color",
  title: "색상",
  values: [{ value: "블랙" }, { value: "핑크" }, { value: "화이트" }],
} as HttpTypes.StoreProductOption

const variant = (
  id: string,
  value: string,
  stock: Partial<HttpTypes.StoreProductVariant>
) =>
  ({
    id,
    options: [{ option_id: "opt_color", value }],
    manage_inventory: true,
    allow_backorder: false,
    ...stock,
  }) as HttpTypes.StoreProductVariant

const variants = [
  variant("v1", "블랙", { inventory_quantity: 23 }),
  variant("v2", "핑크", { inventory_quantity: 3 }),
  variant("v3", "화이트", {
    manage_inventory: false,
    metadata: { unlimitedStock: true },
  }),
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

function render(props: Partial<Parameters<typeof OptionSelect>[0]> = {}) {
  const updateOption = vi.fn()
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
        <OptionSelect
          option={option}
          title="색상"
          updateOption={updateOption}
          variants={variants}
          {...props}
        />
      </NextIntlClientProvider>
    )
  )

  return { updateOption }
}

const rows = () =>
  Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid="option-button"]')
  )
const rowOf = (value: string) =>
  rows().find((row) => row.textContent?.includes(value))

describe("OptionSelect 한 줄 목록", () => {
  it("row shows 재고 23 for single-variant value", () => {
    render()

    expect(rowOf("블랙")?.textContent).toContain("재고 23")
  })

  it("low stock row shows red 3개 남음", () => {
    render()
    const low = rowOf("핑크")?.querySelector('[data-stock="low"]')

    expect(low?.textContent).toBe("3개 남음")
    expect(low?.className).toContain("text-red-500")
  })

  it("value spanning two variants shows no count", () => {
    render({
      variants: [
        ...variants,
        { ...variant("v4", "블랙", { inventory_quantity: 7 }), id: "v4" },
      ],
    })

    expect(rowOf("블랙")?.querySelector("[data-stock]")).toBeNull()
  })

  it("unlimited value shows no count", () => {
    render()

    expect(rowOf("화이트")?.querySelector("[data-stock]")).toBeNull()
  })

  it("group with one image renders blank slot for imageless values", () => {
    render({
      optionImages: (_title, value) => (value === "블랙" ? "file-black" : null),
    })

    expect(rowOf("블랙")?.querySelector("img")).not.toBeNull()
    expect(
      rowOf("핑크")?.querySelector('[data-testid="option-image-blank"]')
    ).not.toBeNull()
  })

  it("group without images renders no slot", () => {
    render({ optionImages: () => null })

    expect(container.querySelector("img")).toBeNull()
    expect(
      container.querySelector('[data-testid="option-image-blank"]')
    ).toBeNull()
  })

  it("clicking the thumbnail opens the viewer and does not select", () => {
    const { updateOption } = render({
      optionImages: (_title, value) => (value === "블랙" ? "file-black" : null),
    })
    const preview = container.querySelector<HTMLElement>(
      '[data-testid="option-image-preview"]'
    )

    act(() => preview?.click())

    expect(
      document.body.querySelector('[data-testid="viewer-value"]')?.textContent
    ).toBe("블랙")
    expect(updateOption).not.toHaveBeenCalled()
  })

  it("choosing in the viewer selects the option", () => {
    const { updateOption } = render({
      optionImages: (_title, value) => (value === "블랙" ? "file-black" : null),
    })

    act(() =>
      container
        .querySelector<HTMLElement>('[data-testid="option-image-preview"]')
        ?.click()
    )
    act(() =>
      document.body
        .querySelector<HTMLElement>('[data-testid="viewer-choose"]')
        ?.click()
    )

    expect(updateOption).toHaveBeenCalledWith("opt_color", "블랙")
  })

  it("closing the viewer returns focus to the thumbnail", async () => {
    render({
      optionImages: (_title, value) => (value === "블랙" ? "file-black" : null),
    })
    const preview = container.querySelector<HTMLElement>(
      '[data-testid="option-image-preview"]'
    )

    act(() => preview?.click())
    await act(async () => {
      document.body
        .querySelector<HTMLElement>('[data-testid="viewer-choose"]')
        ?.click()
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(document.activeElement).toBe(preview)
  })

  it("selected row has data-selected", () => {
    render({ current: "핑크" })

    expect(rowOf("핑크")?.dataset.selected).toBe("true")
    expect(rowOf("블랙")?.dataset.selected).toBeUndefined()
  })
})
