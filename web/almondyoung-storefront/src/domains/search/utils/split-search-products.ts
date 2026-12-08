/**
 * Medusa 가 돌려준 상품을 본 목록과 「비슷한 상품」으로 가른다.
 *
 * 두 목록의 상품을 한 번에 조회하므로 응답이 섞여 온다. Medusa 는 handle 배열의 순서도
 * 지키지 않는다 — 검색이 정한 순서를 여기서 복원한다. 본 목록에 있는 상품은 비슷한 상품에
 * 다시 나오지 않게 한다.
 */
export function splitSearchProducts<T extends { handle?: string | null }>(
  products: T[],
  mainIds: string[],
  similarIds: string[]
): { main: T[]; similar: T[] } {
  const byHandle = new Map<string, T>()
  for (const product of products) {
    if (product.handle) byHandle.set(product.handle, product)
  }

  const pick = (ids: string[]): T[] =>
    ids.flatMap((id) => {
      const product = byHandle.get(id)
      return product ? [product] : []
    })

  const inMain = new Set(mainIds)
  return {
    main: pick(mainIds),
    similar: pick(similarIds.filter((id) => !inMain.has(id))),
  }
}
