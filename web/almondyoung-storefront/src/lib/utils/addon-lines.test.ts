import type { HttpTypes } from "@medusajs/types"
import { describe, expect, it } from "vitest"

import {
  addonIdsOf,
  buildCartLines,
  groupAddonLines,
  linesRemovedWith,
  readAddonLinks,
  resolveAddonChoices,
} from "./addon-lines"

const product = (
  handle: string,
  title: string,
  variants: Array<Record<string, unknown>>,
  metadata: Record<string, unknown> = {}
) =>
  ({ handle, title, variants, metadata }) as unknown as HttpTypes.StoreProduct

describe("readAddonLinks", () => {
  it("drops malformed entries and sorts by sortOrder", () => {
    const links = readAddonLinks({
      addons: [
        { masterId: "b", variantId: "v2", label: null, sortOrder: 2 },
        { masterId: "a", variantId: "v1", label: "x", sortOrder: 1 },
        { masterId: "c" },
        null,
      ],
    })

    expect(links.map((l) => l.masterId)).toEqual(["a", "b"])
    expect(readAddonLinks(undefined)).toEqual([])
  })

  it("drops entries with a bad label, bad sortOrder or missing ids", () => {
    const links = readAddonLinks({
      addons: [
        { masterId: "m", variantId: "v", label: 123, sortOrder: 1 },
        { masterId: "m", variantId: "v", label: null, sortOrder: "bad" },
        { masterId: "m", variantId: "v", label: null, sortOrder: NaN },
        { masterId: "m", variantId: "v", label: null },
        { masterId: "", variantId: "v", label: null, sortOrder: 1 },
        { masterId: "m", label: null, sortOrder: 1 },
        { masterId: "m", variantId: "v", label: "keep", sortOrder: 0 },
      ],
    })

    expect(links).toEqual([
      { masterId: "m", variantId: "v", label: "keep", sortOrder: 0 },
    ])
  })
})

describe("resolveAddonChoices", () => {
  it("drops links whose product or variant is missing", () => {
    const products = [
      product("m1", "상품", [
        {
          id: "mv1",
          title: "옵션",
          metadata: { pimVariantId: "p1" },
          manage_inventory: false,
        },
      ]),
    ]
    const choices = resolveAddonChoices(
      [
        { masterId: "m1", variantId: "p1", label: null, sortOrder: 0 },
        { masterId: "m1", variantId: "pX", label: "a", sortOrder: 1 },
        { masterId: "m2", variantId: "p1", label: "b", sortOrder: 2 },
      ],
      products,
      false,
      "kr"
    )

    expect(choices).toHaveLength(1)
    expect(choices[0].variantId).toBe("mv1")
    expect(choices[0].label).toBe("상품 / 옵션")
    expect(choices[0].soldOut).toBe(false)
  })

  it("uses the label and flags sold out variants", () => {
    const products = [
      product("m1", "상품", [
        {
          id: "mv1",
          title: "옵션",
          metadata: { pimVariantId: "p1" },
          manage_inventory: true,
          allow_backorder: false,
          inventory_quantity: 0,
        },
      ]),
    ]
    const [choice] = resolveAddonChoices(
      [{ masterId: "m1", variantId: "p1", label: "표시명", sortOrder: 0 }],
      products,
      false,
      "kr"
    )

    expect(choice.label).toBe("표시명")
    expect(choice.soldOut).toBe(true)
  })

  it("flags members-only purchase products for non-members only", () => {
    const products = [
      product(
        "m1",
        "상품",
        [
          {
            id: "mv1",
            title: "옵션",
            metadata: { pimVariantId: "p1" },
            manage_inventory: false,
          },
        ],
        { pimPurchaseConstraint: { requiresMembership: true } }
      ),
    ]
    const links = [
      { masterId: "m1", variantId: "p1", label: null, sortOrder: 0 },
    ]

    expect(resolveAddonChoices(links, products, false, "kr")[0].membersOnly).toBe(
      true
    )
    expect(resolveAddonChoices(links, products, true, "kr")[0].membersOnly).toBe(
      false
    )
  })
})

describe("resolveAddonChoices display data", () => {
  const links = [{ masterId: "m1", variantId: "p1", label: null, sortOrder: 0 }]

  const build = (
    productExtra: Record<string, unknown>,
    variantExtra: Record<string, unknown> = {},
    metadata: Record<string, unknown> = {}
  ) => [
    {
      ...product(
        "m1",
        "상품",
        [
          {
            id: "mv1",
            title: "옵션",
            metadata: { pimVariantId: "p1" },
            manage_inventory: false,
            calculated_price: {
              calculated_amount: 12800,
              original_amount: 12800,
            },
            ...variantExtra,
          },
        ],
        metadata
      ),
      ...productExtra,
    } as HttpTypes.StoreProduct,
  ]

  const first = (
    products: HttpTypes.StoreProduct[],
    isMember = false
  ) => resolveAddonChoices(links, products, isMember, "kr")[0]

  it("returns a null thumbnail when the product has none", () => {
    expect(first(build({})).thumbnail).toBeNull()
    expect(first(build({ thumbnail: "https://img/a.png" })).thumbnail).toBe(
      "https://img/a.png"
    )
  })

  it("shows the linked option's image before the product thumbnail", () => {
    const options = [
      { id: "opt-size", title: "용량" },
      { id: "opt-color", title: "색상" },
    ]
    const variantOptions = {
      options: [
        { option_id: "opt-size", value: "5ml" },
        { option_id: "opt-color", value: "핑크" },
      ],
    }
    const images = {
      optionValueImages: { 색상: { 핑크: "file-pink", 블루: "file-blue" } },
    }

    expect(
      first(build({ options, thumbnail: "file-main" }, variantOptions, images))
        .thumbnail
    ).toBe("file-pink")
    expect(
      first(build({ options, thumbnail: "file-main" }, variantOptions))
        .thumbnail
    ).toBe("file-main")
  })

  it("links to the product page unless it is add-on only", () => {
    expect(first(build({})).href).toBe("/kr/products/m1")
    expect(first(build({}, {}, { isAddonOnly: true })).href).toBeNull()
    expect(first(build({}, {}, { isAddonOnly: "true" })).href).toBeNull()
  })

  it("exposes the original price only when it is above the sale price", () => {
    const sale = first(
      build(
        {},
        { calculated_price: { calculated_amount: 9000, original_amount: 12800 } }
      )
    )

    expect(sale.price).toBe(9000)
    expect(sale.originalPrice).toBe(12800)
    expect(first(build({})).price).toBe(12800)
    expect(first(build({})).originalPrice).toBeNull()
  })

  it("never shows a membership line to members", () => {
    const products = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 9600 } },
      { pimPurchaseConstraint: { requiresMembership: true } }
    )

    expect(first(products, true).membership).toBeNull()
  })

  it("marks members-only purchase products", () => {
    const products = build(
      {},
      {},
      { pimPurchaseConstraint: { requiresMembership: true } }
    )

    expect(first(products).membership).toEqual({ kind: "membersOnly" })
  })

  it("hides the membership price when the product hides it", () => {
    const products = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 9600 } },
      { hideMembershipPriceForNonMembers: true }
    )

    expect(first(products).membership).toEqual({ kind: "hidden" })
  })

  it("puts members-only purchase above a hidden or cheaper membership price", () => {
    const products = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 9600 } },
      {
        pimPurchaseConstraint: { requiresMembership: true },
        hideMembershipPriceForNonMembers: true,
      }
    )

    expect(first(products).membership).toEqual({ kind: "membersOnly" })
    expect(first(products, true).membership).toBeNull()
  })

  it("shows the membership price only when below the sale price", () => {
    const cheaper = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 9600 } }
    )
    const same = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 12800 } }
    )
    const higher = build(
      {},
      { metadata: { pimVariantId: "p1", membershipPrice: 15000 } }
    )

    expect(first(cheaper).membership).toEqual({ kind: "price", price: 9600 })
    expect(first(same).membership).toBeNull()
    expect(first(higher).membership).toBeNull()
    expect(first(build({})).membership).toBeNull()
  })
})

describe("buildCartLines", () => {
  it("leaves lines untouched when no addon is chosen", () => {
    const lines = buildCartLines(
      [{ variantId: "a", quantity: 1 }],
      [],
      { k: 1 },
      () => "key"
    )

    expect(lines).toEqual([{ variantId: "a", quantity: 1, metadata: { k: 1 } }])
  })

  it("tags mains with addon_group and addons with addon_of using one key", () => {
    const lines = buildCartLines(
      [
        { variantId: "a", quantity: 1 },
        { variantId: "b", quantity: 2 },
      ],
      [{ variantId: "x", quantity: 3 }],
      { k: 1 },
      () => "key"
    )

    expect(lines).toEqual([
      { variantId: "a", quantity: 1, metadata: { k: 1, addon_group: "key" } },
      { variantId: "b", quantity: 2, metadata: { k: 1, addon_group: "key" } },
      { variantId: "x", quantity: 3, metadata: { addon_of: "key" } },
    ])
  })
})

const main = (id: string, key?: string) => ({
  id,
  metadata: key ? { addon_group: key } : {},
})
const addon = (id: string, key: string) => ({
  id,
  metadata: { addon_of: key },
})

describe("groupAddonLines", () => {
  it("puts addons under the last main of their group", () => {
    const lines = [main("m1", "k"), addon("a1", "k"), main("m2", "k"), main("m3")]
    const grouped = groupAddonLines(lines)

    expect(grouped.map((g) => g.line.id)).toEqual(["m1", "m2", "m3"])
    expect(grouped[0].addons).toEqual([])
    expect(grouped[1].addons.map((a) => a.id)).toEqual(["a1"])
  })

  it("shows addons as plain lines when no main exists", () => {
    const grouped = groupAddonLines([addon("a1", "k"), main("m3")])

    expect(grouped.map((g) => g.line.id)).toEqual(["a1", "m3"])
  })
})

describe("linesRemovedWith", () => {
  it("keeps addons while another main of the group remains", () => {
    const lines = [main("m1", "k"), main("m2", "k"), addon("a1", "k")]

    expect(linesRemovedWith(lines, ["m1"])).toEqual(["m1"])
  })

  it("removes addons when the last main goes", () => {
    const lines = [main("m1", "k"), main("m2", "k"), addon("a1", "k")]

    expect(linesRemovedWith(lines, ["m1", "m2"])).toEqual(["m1", "m2", "a1"])
  })

  it("removes the group addons when the removed id is the last main of its group", () => {
    const lines = [main("m1", "k"), addon("a1", "k"), addon("a2", "k")]

    expect(linesRemovedWith(lines, ["m1"])).toEqual(["m1", "a1", "a2"])
  })

  it("quantity zero on the last main removes its addons", () => {
    const lines = [main("m1", "k"), addon("a1", "k")]

    expect(linesRemovedWith(lines, ["m1"])).toEqual(["m1", "a1"])
  })

  it("removes only the addon line when an addon is removed", () => {
    const lines = [main("m1", "k"), addon("a1", "k")]

    expect(linesRemovedWith(lines, ["a1"])).toEqual(["a1"])
  })
})

describe("addonIdsOf", () => {
  it("returns the addon ids of the main's group", () => {
    const lines = [main("m1", "k"), addon("a1", "k"), addon("a2", "z")]

    expect(addonIdsOf(lines, "m1")).toEqual(["a1"])
    expect(addonIdsOf(lines, "a1")).toEqual([])
  })
})
