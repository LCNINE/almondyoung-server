import type { TimeSale } from "@/lib/api/medusa/time-sale"

/** 레이아웃이 클라이언트로 넘기는 세일. 옵션 id 가 수천 개라 겹치는 목록을 한 번만 싣는다 */
export type PackedTimeSale = TimeSale & {
  /** 걸린 옵션이 전부 멤버십 전용이면 true. 이때 membershipOnlyVariantIds 는 비운다 */
  allMembershipOnly?: boolean
}

const isSameSet = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false
  const ids = new Set(a)

  return b.every((id) => ids.has(id))
}

export function packTimeSales(sales: TimeSale[]): PackedTimeSale[] {
  return sales.map((sale) => {
    // variantIds 가 없는 옛 응답은 productIds 로 판정하므로 그대로 둔다
    if (!sale.variantIds) return sale

    const packed: PackedTimeSale = { ...sale, productIds: [] }
    const { membershipOnlyVariantIds } = sale

    if (
      membershipOnlyVariantIds?.length &&
      isSameSet(sale.variantIds, membershipOnlyVariantIds)
    ) {
      packed.membershipOnlyVariantIds = undefined
      packed.allMembershipOnly = true
    }

    return packed
  })
}

export function unpackTimeSales(sales: PackedTimeSale[]): TimeSale[] {
  return sales.map(({ allMembershipOnly, ...sale }) =>
    allMembershipOnly
      ? { ...sale, membershipOnlyVariantIds: sale.variantIds }
      : sale
  )
}
