import { describe, expect, it } from "vitest"
import { normalizeCategorySort } from "./sort-mapping"

describe("normalizeCategorySort", () => {
  it("정렬 설정이 없는 카테고리는 기본값을 쓴다(리뷰 많은 순)", () => {
    expect(normalizeCategorySort()).toBe("review_count_desc")
    expect(normalizeCategorySort(undefined, null)).toBe("review_count_desc")
  })

  it("신상품 카테고리에 최신순을 지정하면 최신순을 쓴다", () => {
    expect(normalizeCategorySort(undefined, "created_at")).toBe("created_at")
  })

  it("신상품 카테고리는 설정 전에도 기존 최신순을 유지한다", () => {
    expect(normalizeCategorySort(undefined, undefined, "xfpg5f")).toBe(
      "created_at"
    )
    expect(normalizeCategorySort(undefined, null, "xfpg5f")).toBe("created_at")
  })

  it("신상품 카테고리에도 관리자 설정과 고객 선택을 우선한다", () => {
    expect(normalizeCategorySort(undefined, "price_desc", "xfpg5f")).toBe(
      "price_desc"
    )
    expect(normalizeCategorySort("sales_desc", "price_desc", "xfpg5f")).toBe(
      "sales_desc"
    )
  })

  it("사용자가 고른 정렬이 항상 이긴다", () => {
    expect(normalizeCategorySort("price_asc", "created_at")).toBe("price_asc")
    expect(normalizeCategorySort("sales_desc", "price_desc")).toBe("sales_desc")
  })

  it("알 수 없는 고객 정렬은 무시하고 카테고리 기본 정렬을 쓴다", () => {
    expect(normalizeCategorySort("nonsense", "price_desc")).toBe("price_desc")
  })

  it("알 수 없는 카테고리 기본 정렬은 무시하고 리뷰 많은 순을 쓴다", () => {
    expect(normalizeCategorySort(undefined, "nonsense")).toBe(
      "review_count_desc"
    )
  })

  it("고객 정렬과 카테고리 기본 정렬이 모두 알 수 없으면 리뷰 많은 순을 쓴다", () => {
    expect(normalizeCategorySort("nonsense", "nonsense")).toBe(
      "review_count_desc"
    )
  })
})
