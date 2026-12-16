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
