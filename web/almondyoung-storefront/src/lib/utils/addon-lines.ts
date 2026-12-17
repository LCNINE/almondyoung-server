import type { HttpTypes } from "@medusajs/types"

import { readOptionValueImages } from "@/domains/products/product-details/components/product-actions/option-images"

import { isVariantSoldOut } from "./cart-availability"
import { getPricesForVariant } from "./get-product-price"
import {
  getIsMembershipOnly,
  getRequiresMembershipToPurchase,
} from "./product-card"

export type AddonLink = {
  masterId: string
  variantId: string
  label: string | null
  sortOrder: number
}

export type AddonMembership =
  | { kind: "price"; price: number }
  | { kind: "hidden" }
  | { kind: "membersOnly" }

export type AddonChoice = {
  variantId: string
  label: string
  variant: HttpTypes.StoreProductVariant
  soldOut: boolean
  membersOnly: boolean
  thumbnail: string | null
  href: string | null
  price: number | null
  originalPrice: number | null
  membership: AddonMembership | null
}

type LineMetadata = Record<string, unknown> | null | undefined
type GroupableLine = { id: string; metadata?: LineMetadata }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const keyOf = (line: GroupableLine, name: string): string | null => {
  const value = line.metadata?.[name]

  return typeof value === "string" && value ? value : null
}

export function readAddonLinks(metadata: unknown): AddonLink[] {
  const raw = isRecord(metadata) ? metadata.addons : undefined
  if (!Array.isArray(raw)) return []

  const links: AddonLink[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const { masterId, variantId, label, sortOrder } = item
    if (typeof masterId !== "string" || !masterId) continue
    if (typeof variantId !== "string" || !variantId) continue

    if (label !== null && typeof label !== "string") continue
    if (typeof sortOrder !== "number" || !Number.isFinite(sortOrder)) continue

    links.push({ masterId, variantId, label, sortOrder })
  }

  return links.sort((a, b) => a.sortOrder - b.sortOrder)
}

const thumbnailOf = (
  product: HttpTypes.StoreProduct,
  variant: HttpTypes.StoreProductVariant
): string | null => {
  const imageOf = readOptionValueImages(product.metadata)

  for (const selected of variant.options ?? []) {
    const title = product.options?.find(
      (option) => option.id === selected.option_id
    )?.title
    const fileId =
      title && selected.value ? imageOf(title, selected.value) : null

    if (fileId) return fileId
  }

  return product.thumbnail ?? null
}

const isAddonOnly = (product: HttpTypes.StoreProduct): boolean =>
  product.metadata?.isAddonOnly === true ||
  product.metadata?.isAddonOnly === "true"

const readMembershipPrice = (
  variant: HttpTypes.StoreProductVariant
): number | null => {
  const raw = variant.metadata?.membershipPrice
  const value = typeof raw === "string" ? Number(raw) : raw

  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null
}

const resolveMembership = (
  product: HttpTypes.StoreProduct,
  variant: HttpTypes.StoreProductVariant,
  price: number | null,
  isMember: boolean
): AddonMembership | null => {
  if (isMember) return null
  if (getRequiresMembershipToPurchase(product)) return { kind: "membersOnly" }
  if (getIsMembershipOnly(product)) return { kind: "hidden" }

  const membershipPrice = readMembershipPrice(variant)
  if (membershipPrice !== null && price !== null && membershipPrice < price) {
    return { kind: "price", price: membershipPrice }
  }

  return null
}

export function resolveAddonChoices(
  links: AddonLink[],
  products: HttpTypes.StoreProduct[],
  isMember: boolean,
  countryCode: string
): AddonChoice[] {
  const choices: AddonChoice[] = []

  for (const link of links) {
    const product = products.find((p) => p.handle === link.masterId)
    const variant = product?.variants?.find(
      (v) => v.metadata?.pimVariantId === link.variantId
    )
    if (!product || !variant) continue

    const prices = getPricesForVariant(variant)
    const price = prices?.calculated_price_number ?? null
    const original = prices?.original_price_number ?? null

    choices.push({
      variantId: variant.id,
      label: link.label || `${product.title} / ${variant.title}`,
      variant,
      soldOut: isVariantSoldOut(variant),
      membersOnly: !isMember && getRequiresMembershipToPurchase(product),
      thumbnail: thumbnailOf(product, variant),
      href: isAddonOnly(product)
        ? null
        : `/${countryCode}/products/${product.handle}`,
      price,
      originalPrice:
        price !== null && original !== null && original > price
          ? original
          : null,
      membership: resolveMembership(product, variant, price, isMember),
    })
  }

  return choices
}

type NewLine = {
  variantId: string
  quantity: number
  metadata?: Record<string, unknown>
}

export function buildCartLines(
  mains: { variantId: string; quantity: number }[],
  addons: { variantId: string; quantity: number }[],
  baseMetadata: Record<string, unknown> | undefined,
  newKey: () => string
): NewLine[] {
  if (addons.length === 0) {
    return mains.map((main) => ({
      ...main,
      ...(baseMetadata ? { metadata: baseMetadata } : {}),
    }))
  }

  const key = newKey()

  return [
    ...mains.map((main) => ({
      ...main,
      metadata: { ...baseMetadata, addon_group: key },
    })),
    ...addons.map((addon) => ({ ...addon, metadata: { addon_of: key } })),
  ]
}

export function groupAddonLines<T extends GroupableLine>(
  lines: T[]
): { line: T; addons: T[] }[] {
  const lastMainIndex = new Map<string, number>()
  lines.forEach((line, index) => {
    const key = keyOf(line, "addon_group")
    if (key) lastMainIndex.set(key, index)
  })

  const addonsByKey = new Map<string, T[]>()
  const attached = new Set<T>()
  for (const line of lines) {
    const key = keyOf(line, "addon_of")
    if (!key || !lastMainIndex.has(key)) continue

    addonsByKey.set(key, [...(addonsByKey.get(key) ?? []), line])
    attached.add(line)
  }

  const result: { line: T; addons: T[] }[] = []
  lines.forEach((line, index) => {
    if (attached.has(line)) return

    const key = keyOf(line, "addon_group")
    const isLastMain = key !== null && lastMainIndex.get(key) === index

    result.push({
      line,
      addons: isLastMain ? (addonsByKey.get(key) ?? []) : [],
    })
  })

  return result
}

export function linesRemovedWith<T extends GroupableLine>(
  lines: T[],
  removedIds: string[]
): string[] {
  const removed = new Set(removedIds)
  const touchedGroups = new Set<string>()
  const survivingGroups = new Set<string>()

  for (const line of lines) {
    const key = keyOf(line, "addon_group")
    if (!key) continue

    if (removed.has(line.id)) touchedGroups.add(key)
    else survivingGroups.add(key)
  }

  const orphanAddonIds = lines
    .filter((line) => {
      const key = keyOf(line, "addon_of")

      return (
        key !== null &&
        !removed.has(line.id) &&
        touchedGroups.has(key) &&
        !survivingGroups.has(key)
      )
    })
    .map((line) => line.id)

  return [...removedIds, ...orphanAddonIds]
}

export function addonIdsOf<T extends GroupableLine>(
  lines: T[],
  mainId: string
): string[] {
  const main = lines.find((line) => line.id === mainId)
  const key = main ? keyOf(main, "addon_group") : null
  if (!key) return []

  return lines.filter((line) => keyOf(line, "addon_of") === key).map((l) => l.id)
}
