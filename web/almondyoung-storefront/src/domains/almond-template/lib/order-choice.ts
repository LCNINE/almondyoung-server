import { getPricesForVariant } from "@/lib/utils/get-product-price"

export type OrderChoice = { optionName?: string; price?: string }

type ChoiceVariant = {
  id?: string
  title?: string | null
  options?: { value?: string | null }[] | null
  calculated_price?: unknown
}

// 편집기에 보여 줄 고른 옵션 이름과 가격. 가격은 상품 상세와 같은 헬퍼가 준 값만 쓴다
export function orderChoiceOf(
  product: { variants?: ChoiceVariant[] | null } | null | undefined,
  variantId: string
): OrderChoice | undefined {
  const variant = product?.variants?.find((item) => item.id === variantId)
  if (!variant) return undefined
  const optionName =
    variant.options
      ?.map((option) => option.value)
      .filter(Boolean)
      .join(" / ") ||
    variant.title ||
    undefined
  const price = getPricesForVariant(variant)?.calculated_price
  const choice: OrderChoice = {
    ...(optionName ? { optionName } : {}),
    ...(price ? { price } : {}),
  }

  return optionName || price ? choice : undefined
}
