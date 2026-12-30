"use client"

import type { SortOptions } from "@/domains/category/components/refinement-list/sort-products"
import {
  isSortedOption,
  mapSortParams,
} from "@/domains/category/utils/sort-mapping"
import { listProducts, listProductsSorted } from "@/lib/api/medusa/products"
import type { HttpTypes } from "@medusajs/types"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useCallback, useMemo } from "react"

type ProductPage = {
  response: { products: HttpTypes.StoreProduct[]; count: number }
  nextPage: number | null
}

type UseCategoryProductsParams = {
  sortBy: SortOptions
  limit: number
  countryCode: string
  categoryIds?: string[]
  collectionId?: string
  productsIds?: string[]
  initialProducts: HttpTypes.StoreProduct[]
  initialNextPage: number | null
  totalCount: number
}

/**
 * 카테고리 상품을 무한 로드함. 첫 페이지는 서버에서 받은 initialData 로 채우고,
 * 2페이지부터 listProducts/listProductsSorted 를 호출함
 */
export function useCategoryProducts({
  sortBy,
  limit,
  countryCode,
  categoryIds,
  collectionId,
  productsIds,
  initialProducts,
  initialNextPage,
  totalCount,
}: UseCategoryProductsParams) {
  const {
    data,
    error,
    isFetchingNextPage,
    fetchNextPage: fetchNextPageRaw,
    hasNextPage,
  } = useInfiniteQuery<ProductPage, Error>({
    queryKey: [
      "category-products",
      sortBy,
      limit,
      countryCode,
      categoryIds ?? null,
      collectionId ?? null,
      productsIds ?? null,
    ],
    initialPageParam: 1,
    getNextPageParam: (lastPage) => lastPage.nextPage ?? undefined,
    queryFn: async ({ pageParam }) => {
      const page = pageParam as number

      if (isSortedOption(sortBy)) {
        const { sortBy: mappedSortBy, order } = mapSortParams(sortBy)
        const result = await listProductsSorted({
          pageParam: page,
          sortBy: mappedSortBy,
          order,
          countryCode,
          categoryId: categoryIds,
          collectionId,
          productIds: productsIds,
          limit,
        })
        return { response: result.response, nextPage: result.nextPage }
      }

      const result = await listProducts({
        pageParam: page,
        countryCode,
        queryParams: {
          limit,
          order: "-created_at",
          category_id: categoryIds,
          collection_id: collectionId ? [collectionId] : undefined,
          id: productsIds,
        },
      })
      return { response: result.response, nextPage: result.nextPage }
    },
    initialData: {
      pages: [
        {
          response: { products: initialProducts, count: totalCount },
          nextPage: initialNextPage,
        },
      ],
      pageParams: [1],
    },
    initialDataUpdatedAt: Date.now(),
  })

  const allProducts = useMemo(() => {
    const products = data ? data.pages.flatMap((p) => p.response.products) : []
    const seen = new Set<string>()

    return products.filter((product) => {
      const id = product.id
      if (!id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  }, [data])

  const fetchNextPage = useCallback(() => {
    void fetchNextPageRaw({ cancelRefetch: false })
  }, [fetchNextPageRaw])

  const nextPage = data?.pages.at(-1)?.nextPage ?? null

  return {
    allProducts,
    error,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
    nextPage,
  }
}
