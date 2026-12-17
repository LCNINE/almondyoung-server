import type { HttpTypes } from "@medusajs/types"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function readOptionValueImages(
  metadata: unknown
): (optionTitle: string, value: string) => string | null {
  const images = isRecord(metadata) ? metadata.optionValueImages : undefined

  return (optionTitle, value) => {
    if (!isRecord(images)) return null

    const byValue = images[optionTitle]
    if (!isRecord(byValue)) return null

    const fileId = byValue[value]

    return typeof fileId === "string" && fileId ? fileId : null
  }
}

type OptionImageOf = ReturnType<typeof readOptionValueImages>

export function variantOptionImage(
  variant: HttpTypes.StoreProductVariant,
  options: HttpTypes.StoreProductOption[] | null | undefined,
  imageOf: OptionImageOf
): string | null {
  for (const option of options ?? []) {
    const value = variant.options?.find((o) => o.option_id === option.id)?.value
    const fileId = option.title && value ? imageOf(option.title, value) : null
    if (fileId) return fileId
  }

  return null
}
