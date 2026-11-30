import type { StoreProductCategoryTree } from "@/lib/types/medusa-category"
import { getCategoryThumbnail } from "./category-thumbnail"

export type MenuCategory = {
  id: string
  name: string
  handle: string
  /** 대분류만 채운다. 메뉴는 대분류 그림만 보여 준다 */
  thumbnail: string | null
  category_children: MenuCategory[]
}

// 대분류 > 중분류 > 소분류
const MENU_DEPTH = 3

function toMenuCategory(
  category: StoreProductCategoryTree,
  depth: number
): MenuCategory {
  return {
    id: category.id,
    name: category.name,
    handle: category.handle,
    thumbnail: depth === 1 ? getCategoryThumbnail(category) : null,
    category_children:
      depth < MENU_DEPTH
        ? (category.category_children ?? []).map((child) =>
            toMenuCategory(child, depth + 1)
          )
        : [],
  }
}

/** 카테고리 트리에서 메가메뉴가 그리는 값만 남긴다. 트리 원본은 모든 화면 HTML 에 300KB 로 실린다 */
export function toMenuCategories(
  categories: StoreProductCategoryTree[]
): MenuCategory[] {
  return categories.map((category) => toMenuCategory(category, 1))
}
