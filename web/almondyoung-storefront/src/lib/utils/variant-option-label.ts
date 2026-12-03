export type VariantOptionSource = {
  title?: string | null
  options?: readonly { value: string; option?: { title?: string | null } | null }[] | null
}

export function getVariantOptionLabel(
  variant: VariantOptionSource | null | undefined,
  fallbackTitle?: string | null
): string | null {
  const options = variant?.options
  const optionLabel = options
    ?.filter((option) => option.value !== "기본 옵션값")
    .map((option) => `${option.option?.title}: ${option.value}`)
    .join(" / ")

  if (optionLabel) return optionLabel
  if (options?.length) return null

  return fallbackTitle && fallbackTitle !== "Default" && fallbackTitle !== "기본 옵션값" ? fallbackTitle : null
}
