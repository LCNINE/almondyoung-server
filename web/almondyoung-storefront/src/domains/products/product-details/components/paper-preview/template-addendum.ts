// 템플릿 상품의 상세 설명은 게시할 때 덧붙인 내용이다. 상세 본문의 시안 이미지 바로 아래에 두고 맨 아래에서는 다시 그리지 않는다
export function placeDescription(
  description: string | null | undefined,
  hasTemplateDetail: boolean
): { addendum?: string; hideBottom: boolean } {
  if (!hasTemplateDetail) return { hideBottom: false }

  const addendum = description?.trim()

  return { addendum: addendum || undefined, hideBottom: true }
}
