// 템플릿 상품의 상세 설명은 게시할 때 덧붙인 내용이다. 상세 본문의 시안 이미지 바로 아래에 두고 맨 아래에서는 다시 그리지 않는다
export function placeDescription(
  description: string | null | undefined,
  hasTemplateDetail: boolean
): { addendum?: string; templateProduct: boolean } {
  if (!hasTemplateDetail) return { templateProduct: false }

  const addendum = description?.trim()

  return { addendum: addendum || undefined, templateProduct: true }
}

export type BottomDetail = "markdown" | "html" | "images" | "none"

// 상세 맨 아래에 무엇을 그릴지. 템플릿 상품은 마크다운 설명이 시안 아래로 옮겨 갔고,
// 상세 이미지 대체는 상품 사진(시안)을 한 번 더 늘어놓을 뿐이라 그리지 않는다. 직접 넣은 상세 HTML 은 그대로 둔다
export function bottomDetail({
  templateProduct,
  description,
  descriptionHtml,
}: {
  templateProduct: boolean
  description?: string
  descriptionHtml?: string
}): BottomDetail {
  if (!templateProduct && description?.trim()) return "markdown"
  if (descriptionHtml) return "html"

  return templateProduct ? "none" : "images"
}
