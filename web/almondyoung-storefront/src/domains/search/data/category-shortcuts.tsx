import "server-only"
import { getCategoryThumbnail } from "@/domains/category/utils/category-thumbnail"
import { BRAND_CATEGORY_HANDLE } from "@/lib/constants/brand"
import { listRootCategoriesCached } from "@/lib/data/category"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { SearchCategoryShortcuts } from "../components/search-category-shortcuts"
import { matchCategoriesForQuery } from "../utils/match-category"

/**
 * 검색어(또는 고쳐 찾은 말)가 카테고리 이름과 통째로 같으면 결과 최상단에 띄울 카드를 만든다.
 *
 * listRootCategoriesCached 는 비활성·회원전용 필터가 끝난 트리라(헤더와 공유, 요청당 1회)
 * 손님이 못 들어가는 카테고리로는 보내지 않는다. 브랜드관 아래는 뺀다 — 브랜드 카드가 받는다.
 * 장식이므로 실패는 null 로 흡수한다 — 카드 때문에 검색 페이지가 죽으면 안 된다.
 */
export async function resolveCategoryShortcuts(
  queries: string[]
): Promise<React.ReactNode> {
  const wanted = queries.filter((query) => query.trim().length > 0)
  if (wanted.length === 0) return null

  try {
    const roots = await listRootCategoriesCached()
    const matches = matchCategoriesForQuery(roots, wanted, [
      BRAND_CATEGORY_HANDLE,
    ])
    if (matches.length === 0) return null

    return (
      <SearchCategoryShortcuts
        items={matches.map(({ category, handlePath, parentName }) => {
          const thumbnail = getCategoryThumbnail(category)
          return {
            label: parentName ? `${parentName} › ${category.name}` : category.name,
            href: `/category/${handlePath.join("/")}`,
            thumbnailUrl: thumbnail ? getThumbnailUrl(thumbnail) : null,
          }
        })}
      />
    )
  } catch (error) {
    console.error("[search] 카테고리 바로가기 매칭 실패:", error)
    return null
  }
}
