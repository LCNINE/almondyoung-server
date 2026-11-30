"use server"

import { sdk } from "@/lib/config/medusa"
import { getAuthHeaders } from "@lib/data/cookies"
import {
  getMembershipAwareCacheTags,
  getMembershipSegmentHeader,
} from "@lib/data/membership-cache-tags"
import type { HttpTypes } from "@medusajs/types"
import type { ProductSortBy, ProductSortOrder } from "@/lib/types/common/filter"
import { PRODUCT_LIST_TAG } from "@lib/data/cache-tags"
import { PRODUCT_LIST_FIELDS } from "@lib/data/product-fields"
import { toListProducts } from "@lib/utils/list-product"
import { getRegion, retrieveRegion } from "./regions"

/**
 * handle 로 조회할 때 붙일 방문자 무관 캐시 태그.
 * `/api/revalidate` 가 `product-{handle}` 로 무효화하므로 문자열/배열 모두 태그를 걸어야 한다.
 */
// regionId 만 넘기는 호출부(홈 섹션 등)는 getRegion 이 일시 실패하면 undefined 를 넘긴다.
// 그때 throw 하면 섹션이 통째로 깨지므로 기본 지역으로 폴백해 재조회한다.
const DEFAULT_REGION = process.env.NEXT_PUBLIC_DEFAULT_REGION || "kr"

const toProductHandleTags = (handle: unknown): string[] => {
  if (typeof handle === "string") return [`product-${handle}`]
  if (Array.isArray(handle)) {
    return handle
      .filter((h): h is string => typeof h === "string" && h.length > 0)
      .map((h) => `product-${h}`)
  }
  return []
}

export const getProductForQuickAdd = async (
  productId: string,
  countryCode: string
): Promise<HttpTypes.StoreProduct | null> => {
  const region = await getRegion(countryCode)
  if (!region) return null

  const headers = { ...(await getAuthHeaders()) }

  return sdk.client
    .fetch<{ products: HttpTypes.StoreProduct[] }>(`/store/products`, {
      method: "GET",
      query: {
        id: [productId],
        region_id: region.id,
        // +metadata: 멤버십 전용 구매 게이트 판정용. 빠지면 비회원에게도 담기가 열린다.
        fields:
          "*variants.calculated_price,+variants.inventory_quantity,*variants.options,+variants.manage_inventory,+variants.allow_backorder,+variants.metadata,*options,+metadata",
      },
      headers,
    })
    .then(({ products }) => products[0] ?? null)
    .catch(() => null)
}

export const listProducts = async ({
  pageParam = 1,
  queryParams,
  countryCode,
  regionId,
}: {
  pageParam?: number
  queryParams?: HttpTypes.FindParams & HttpTypes.StoreProductListParams
  countryCode?: string
  regionId?: string
}): Promise<{
  response: { products: HttpTypes.StoreProduct[]; count: number }
  nextPage: number | null
  queryParams?: HttpTypes.FindParams & HttpTypes.StoreProductListParams
}> => {
  if (!countryCode && !regionId) {
    countryCode = DEFAULT_REGION
  }

  const limit = queryParams?.limit || 12
  const _pageParam = Math.max(pageParam, 1)
  const offset = _pageParam === 1 ? 0 : (_pageParam - 1) * limit

  let region: HttpTypes.StoreRegion | undefined | null

  if (countryCode) {
    region = await getRegion(countryCode)
  } else {
    region = await retrieveRegion(regionId!)
  }

  if (!region) {
    return {
      response: { products: [], count: 0 },
      nextPage: null,
    }
  }

  const headers = {
    ...(await getAuthHeaders()),
    ...(await getMembershipSegmentHeader()),
  }

  // 목록 태그는 멤버십/로그인 상태별로 분리(회원/비회원 캐시 격리).
  // handle 조회 시엔 방문자 무관 태그를 추가해 재고 변경 시 revalidateTag 로 무효화 가능하게.
  // 검색·카테고리는 handle 을 배열로 넘기므로 각각에 태그를 건다.
  const listTags = await getMembershipAwareCacheTags("products")
  const handleTag = toProductHandleTags(queryParams?.handle)
  const tags = [...listTags, ...handleTag, PRODUCT_LIST_TAG]
  const next = {
    ...(tags.length ? { tags } : {}),
    revalidate: 3600,
  }

  return sdk.client
    .fetch<{ products: HttpTypes.StoreProduct[]; count: number }>(
      `/store/products`,
      {
        method: "GET",
        query: {
          limit,
          offset,
          region_id: region?.id,
          fields: PRODUCT_LIST_FIELDS,
          ...queryParams,
        },
        headers,
        next,
      }
    )
    .then(({ products, count }) => {
      const nextPage = count > offset + limit ? pageParam + 1 : null

      return {
        response: {
          // handle 하나로 부르면 상세 화면이라 SEO 값이 필요하다
          products:
            typeof queryParams?.handle === "string"
              ? products
              : toListProducts(products),
          count,
        },
        nextPage: nextPage,
        queryParams,
      }
    })
}

/**
 * 정렬된 상품 목록 조회 API
 * 서버의 /store/products-sorted 엔드포인트를 호출합니다.
 *
 * @param sortBy - 정렬 기준 (min_price, max_price, sales_count, review_count)
 * @param order - 정렬 순서 (asc, desc)
 */
export const listProductsSorted = async ({
  pageParam = 1,
  sortBy = "sales_count",
  order = "desc",
  countryCode,
  regionId,
  categoryId,
  collectionId,
  productIds,
  limit = 12,
}: {
  pageParam?: number
  sortBy?: ProductSortBy
  order?: ProductSortOrder
  countryCode?: string
  regionId?: string
  categoryId?: string[]
  collectionId?: string
  productIds?: string[]
  limit?: number
}): Promise<{
  response: { products: HttpTypes.StoreProduct[]; count: number }
  nextPage: number | null
}> => {
  if (!countryCode && !regionId) {
    countryCode = DEFAULT_REGION
  }

  const _pageParam = Math.max(pageParam, 1)
  const offset = _pageParam === 1 ? 0 : (_pageParam - 1) * limit

  let region: HttpTypes.StoreRegion | undefined | null

  if (countryCode) {
    region = await getRegion(countryCode)
  } else {
    region = await retrieveRegion(regionId!)
  }

  if (!region) {
    return {
      response: { products: [], count: 0 },
      nextPage: null,
    }
  }

  const headers = {
    ...(await getAuthHeaders()),
    ...(await getMembershipSegmentHeader()),
  }

  const listTags = await getMembershipAwareCacheTags("products")
  const tags = [...listTags, PRODUCT_LIST_TAG]
  const next = {
    tags,
    revalidate: 3600,
  }

  // 쿼리 파라미터 구성
  const query: Record<string, string | string[]> = {
    sort_by: sortBy,
    order,
    limit: String(limit),
    offset: String(offset),
    currency_code: region.currency_code,
  }

  if (categoryId) {
    query.category_id = categoryId
  }

  if (collectionId) {
    query.collection_id = collectionId
  }

  if (productIds) {
    query.id = productIds
  }

  return sdk.client
    .fetch<{
      products: HttpTypes.StoreProduct[]
      count: number
    }>(`/store/products-sorted`, {
      method: "GET",
      query,
      headers,
      next,
    })
    .then(({ products, count }) => {
      const nextPage = count > offset + limit ? pageParam + 1 : null

      return {
        response: {
          products: toListProducts(products),
          count,
        },
        nextPage,
      }
    })
}

const MEMBERSHIP_PAGE_LIMIT = 200

/**
 * 주어진 카테고리들(OR)에 속한 상품마다 그 상품이 붙은 카테고리 id 목록.
 * 분야 브랜드 화면이 "이 분야 상품 중 어느 브랜드에 몇 개" 를 세는 데 쓴다.
 * 비로그인 조회라 회원 전용 상품은 빠진다(응답 미들웨어가 metadata 로 거른다).
 */
export const listProductCategoryMemberships = async (
  categoryIds: string[]
): Promise<{ id: string; categoryIds: string[] }[]> => {
  const result: { id: string; categoryIds: string[] }[] = []

  for (let offset = 0; ; offset += MEMBERSHIP_PAGE_LIMIT) {
    const { products, count } = await sdk.client.fetch<{
      products: { id: string; categories?: { id: string }[] | null }[]
      count: number
    }>(`/store/products`, {
      method: "GET",
      query: {
        category_id: categoryIds,
        fields: "id,+metadata,categories.id",
        limit: MEMBERSHIP_PAGE_LIMIT,
        offset,
      },
      next: { tags: [PRODUCT_LIST_TAG], revalidate: 3600 },
    })

    for (const p of products) {
      result.push({
        id: p.id,
        categoryIds: (p.categories ?? []).map((c) => c.id),
      })
    }

    if (offset + MEMBERSHIP_PAGE_LIMIT >= count) return result
  }
}
