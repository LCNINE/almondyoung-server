"use client"

import { ProductCardSkeleton } from "@/components/skeletons/products-skeleton"
import type { SortOptions } from "@/domains/category/components/refinement-list/sort-products"
import { useCategoryProducts } from "@/domains/category/hooks/use-category-products"
import { useProductGridVirtualizer } from "@/domains/category/hooks/use-product-grid-virtualizer"
import { useWishlistIds } from "@/domains/category/hooks/use-wishlist-ids"
import { countPendingRows } from "@/domains/category/utils/pending-rows"
import ProductCard from "@/domains/products/components/product-card"
import {
  filterProductsByMembershipVisibility,
  getHideMembershipPriceForNonMembers,
} from "@/lib/utils/product-card"
import type { HttpTypes } from "@medusajs/types"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"

type InfiniteProductsProps = {
  initialProducts: HttpTypes.StoreProduct[]
  initialNextPage: number | null
  totalCount: number
  sortBy: SortOptions
  limit: number
  categoryIds?: string[]
  collectionId?: string
  productsIds?: string[]
  countryCode: string
  isMembership: boolean
  isLoggedIn: boolean
  initialWishlistIds: string[]
  paginationLinks?: ReactNode
}

export default function InfiniteProducts({
  initialProducts,
  initialNextPage,
  totalCount,
  sortBy,
  limit,
  categoryIds,
  collectionId,
  productsIds,
  countryCode,
  isMembership,
  isLoggedIn,
  initialWishlistIds,
  paginationLinks,
}: InfiniteProductsProps) {
  const t = useTranslations("category.products")

  const {
    allProducts,
    error,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
    nextPage,
  } = useCategoryProducts({
    sortBy,
    limit,
    countryCode,
    categoryIds,
    collectionId,
    productsIds,
    initialProducts,
    initialNextPage,
    totalCount,
  })
  const wishlistSet = useWishlistIds({ isLoggedIn, initialWishlistIds })

  const visibleProducts = filterProductsByMembershipVisibility(
    allProducts,
    isMembership
  )

  const { listRef, virtualizer, virtualItems, columns, rowCount, rowHeight } =
    useProductGridVirtualizer({
      itemCount: visibleProducts.length,
      // 실패하면 자리를 접어 다시 시도 버튼이 목록 바로 아래에 보이게 한다
      getPendingRowCount: (columns) =>
        error
          ? Number(hasNextPage)
          : countPendingRows({
              itemCount: visibleProducts.length,
              columns,
              nextPage,
              totalCount,
              limit,
            }),
      hasNextPage,
      isFetchingNextPage,
      onLoadMore: fetchNextPage,
    })

  return (
    <>
      <div
        ref={listRef}
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
        data-testid="products-list"
      >
        {virtualItems.map((virtualRow) => {
          const isPendingRow = virtualRow.index >= rowCount
          const start = virtualRow.index * columns
          const rowProducts = visibleProducts.slice(start, start + columns)

          return (
            <div
              key={virtualRow.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${rowHeight}px`,
                transform: `translateY(${
                  virtualRow.start - virtualizer.options.scrollMargin
                }px)`,
              }}
            >
              {isPendingRow ? (
                error ? (
                  <div className="flex justify-center py-8">
                    <button
                      type="button"
                      onClick={() => fetchNextPage()}
                      className="text-sm text-gray-500 underline underline-offset-4 hover:text-gray-700"
                    >
                      {t("loadMoreFailed")} · {t("retry")}
                    </button>
                  </div>
                ) : (
                  <>
                    {virtualRow.index === rowCount && (
                      <p role="status" className="sr-only">
                        {t("loadingMore")}
                      </p>
                    )}
                    <div
                      aria-hidden
                      className="grid grid-cols-2 gap-x-6 lg:grid-cols-3 xl:grid-cols-4"
                    >
                      {Array.from({ length: columns }, (_, i) => (
                        <ProductCardSkeleton key={i} />
                      ))}
                    </div>
                  </>
                )
              ) : (
                <ul className="grid grid-cols-2 gap-x-6 lg:grid-cols-3 xl:grid-cols-4">
                  {rowProducts.map((p) => (
                    <li key={p.id}>
                      <ProductCard
                        product={p}
                        isMembership={isMembership}
                        isMembershipOnly={getHideMembershipPriceForNonMembers(
                          p
                        )}
                        isWishlisted={wishlistSet.has(p.id ?? "")}
                        countryCode={countryCode}
                        priority={virtualRow.index === 0}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>

      {!hasNextPage && visibleProducts.length > limit && (
        <p className="py-8 text-center text-sm text-gray-500">{t("noMore")}</p>
      )}
      {/* 서버의 페이지 링크도 무한 로드의 완료 상태를 따른다. */}
      {hasNextPage && paginationLinks}
    </>
  )
}
