import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: object) =>
    `${ns}.${key}${values ? JSON.stringify(values) : ""}`,
}))

import { ProductInfoAccordion } from "./product-info-accordion"

const render = (props: object) =>
  renderToStaticMarkup(createElement(ProductInfoAccordion, props))

describe("product info accordion shipping note", () => {
  it("keeps the average delivery note for ordinary products", () => {
    const html = render({})
    expect(html).toContain("shippingNote1")
    expect(html).not.toContain("productionTime")
  })

  it("replaces it with the production time for a known print kind", () => {
    const html = render({ isPrintProduct: true, printKind: "menu" })
    expect(html).toContain("productionTime{&quot;min&quot;:2,&quot;max&quot;:3}")
    expect(html).not.toContain("shippingNote1")
  })

  it("shows neither for a print product of unknown kind", () => {
    const html = render({ isPrintProduct: true, printKind: "diploma" })
    expect(html).not.toContain("productionTime")
    expect(html).not.toContain("shippingNote1")
  })
})
