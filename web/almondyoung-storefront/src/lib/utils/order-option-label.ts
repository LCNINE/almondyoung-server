interface OrderOptionLabelItem {
  variant_title?: string | null
  variant?: {
    title?: string | null
    options?: Array<{
      value?: string | null
      option?: { title?: string | null } | null
    }> | null
  } | null
}

// 옵션 없는 상품을 Medusa 로 보낼 때 채워 넣는 값이라 고객에게 보이지 않는다
const PLACEHOLDERS = new Set(["기본 옵션값", "기본 품목", "Default"])

/** 주문·장바구니 줄의 옵션 문구. 보여 줄 옵션이 없으면 null. */
export function orderOptionLabel(item: OrderOptionLabelItem): string | null {
  const options = item.variant?.options ?? []

  if (options.length > 0) {
    const label = options
      .filter(({ value }) => value && !PLACEHOLDERS.has(value))
      .map(({ option, value }) =>
        option?.title ? `${option.title}: ${value}` : value
      )
      .join(" / ")

    return label || null
  }

  const title = item.variant?.title || item.variant_title

  return title && !PLACEHOLDERS.has(title) ? title : null
}
