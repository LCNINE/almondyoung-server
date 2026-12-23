"use client"

import { useTranslations } from "next-intl"
import { VariantPrice } from "@/lib/types/common/price"
import { ProductMembershipBadge } from "@/components/shared/badges/product-membership-badge"

interface Props {
  price: Pick<
    VariantPrice,
    "calculated_price_number" | "original_price_number"
  >
  membershipPrice: number
  isMembership: boolean
  isMembershipOnly: boolean
  /** 이 가격이 타임세일 price list 에서 나왔는지. */
  isTimeSale?: boolean
  /** 멤버십 세일가만 있는 옵션(멤버십 전용 특가). */
  isMembershipOnlySale?: boolean
}

// 멤버십 전용 특가를 회원에게: 일반가는 그대로 두고 그 아래 특가를 강조한다.
function MembershipSalePrice({
  original,
  sale,
}: {
  original: number
  sale: number
}) {
  const t = useTranslations("home.timeSale")

  return (
    <div className="flex flex-col gap-1">
      <span className="text-foreground text-[15px] font-bold whitespace-nowrap">
        {original.toLocaleString()}원
      </span>
      <div className="flex flex-col gap-0.5 text-[#ffa500]">
        <ProductMembershipBadge size="sm" label={t("membershipBadge")} />
        <span className="text-[15px] font-bold whitespace-nowrap">
          {sale.toLocaleString()}원
        </span>
        {original > sale && (
          <span className="hidden text-[11px] font-medium md:block">
            {t("membershipSavings", {
              amount: (original - sale).toLocaleString(),
            })}
          </span>
        )}
      </div>
    </div>
  )
}

function TimeSalePrice({
  original,
  sale,
  showMembershipBadge,
}: {
  original: number
  sale: number
  showMembershipBadge: boolean
}) {
  const percent = Math.round(((original - sale) / original) * 100)

  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[13px] text-[#8b95a1] line-through">
        {original.toLocaleString()}원
      </span>
      <div className="flex items-baseline gap-1.5">
        <span className="text-[17px] leading-none font-bold text-[#f04452]">
          {percent}%
        </span>
        <span className="text-[17px] leading-none font-bold whitespace-nowrap text-[#191f28]">
          {sale.toLocaleString()}원
        </span>
      </div>
      {showMembershipBadge && (
        <ProductMembershipBadge
          size="sm"
          label="멤버십 할인가"
          className="mt-1"
        />
      )}
    </div>
  )
}

export default function ProductPrice({
  price,
  membershipPrice,
  isMembership,
  isMembershipOnly,
  isTimeSale,
  isMembershipOnlySale = false,
}: Props) {
  if (!price) {
    return null
  }

  if (isMembership && isMembershipOnlySale) {
    return (
      <MembershipSalePrice
        original={price.original_price_number}
        sale={price.calculated_price_number}
      />
    )
  }

  // 멤버십가 비공개 상품·멤버십 전용 특가: 비회원에게 일반 판매가는 그대로 보여주고,
  // 멤버십가 숫자 영역만 "멤버십 회원 공개"로 대체 (상품 숨김/구매 제한 아님)
  if (!isMembership && (isMembershipOnly || isMembershipOnlySale)) {
    // 일반 타임세일가는 모두에게 적용되는 공개 가격이라 그대로 보여주고, 멤버십가 숫자만 숨긴다.
    const publicSale =
      isTimeSale &&
      !isMembershipOnlySale &&
      price.calculated_price_number < price.original_price_number

    return (
      <div className="flex flex-col gap-1">
        {publicSale ? (
          <TimeSalePrice
            original={price.original_price_number}
            sale={price.calculated_price_number}
            showMembershipBadge={false}
          />
        ) : (
          <span className="text-foreground text-[15px] font-bold whitespace-nowrap">
            {price.original_price_number.toLocaleString()}원
          </span>
        )}
        <div className="flex flex-col gap-0.5 text-[#ffa500]">
          <ProductMembershipBadge size="sm" label="멤버십 할인가" />
          <span className="text-[15px] font-bold">멤버십 회원 공개</span>
        </div>
      </div>
    )
  }

  // 멤버: Medusa가 실제 적용한 할인 (price list 기반)
  const memberDiscount = Math.round(
    ((price.original_price_number - price.calculated_price_number) /
      price.original_price_number) *
      100
  )
  const hasMemberDiscount = memberDiscount > 0

  // 비멤버: metadata 기반 잠재 할인 (가입 시 혜택 안내용)
  const metadataDiscount = Math.round(
    ((price.original_price_number - membershipPrice) /
      price.original_price_number) *
      100
  )
  const hasMetadataDiscount = metadataDiscount > 0

  // 타임세일 중에는 미구독자의 calculated_price 도 정가보다 낮다. 아래 미구독 분기는
  // "calculated_price = 멤버십가" 라는 전제 위에 있어서, 그대로 두면 세일가가 화면 어디에도
  // 안 나온다 — 정가만 취소선으로 찍히고 실제 결제가는 사라진다.
  if (!isMembership && hasMemberDiscount) {
    const saleDiscount = memberDiscount
    // 멤버십가가 지금 보고 있는 값보다 쌀 때만 가입 유인이 된다. 세일가가 더 싸면 거짓말이 된다.
    const membershipStillCheaper =
      membershipPrice > 0 && membershipPrice < price.calculated_price_number

    if (isTimeSale) {
      return (
        <TimeSalePrice
          original={price.original_price_number}
          sale={price.calculated_price_number}
          showMembershipBadge={membershipStillCheaper}
        />
      )
    }

    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1 text-[13px] text-gray-400">
          <span className="shrink-0 font-bold">{saleDiscount}%</span>
          <span className="min-w-0 truncate line-through">
            {price.original_price_number.toLocaleString()}원
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="text-foreground text-[16px] leading-none font-bold whitespace-nowrap">
            {price.calculated_price_number.toLocaleString()}원
          </span>
        </div>
        {membershipStillCheaper && (
          <div className="flex flex-col gap-0.5 text-[#ffa500]">
            <ProductMembershipBadge size="sm" label="멤버십 할인가" />
            <span className="text-[15px] font-bold whitespace-nowrap">
              {membershipPrice.toLocaleString()}원
            </span>
          </div>
        )}
      </div>
    )
  }

  if (isMembership) {
    if (isTimeSale && hasMemberDiscount) {
      return (
        <TimeSalePrice
          original={price.original_price_number}
          sale={price.calculated_price_number}
          showMembershipBadge
        />
      )
    }

    // Medusa price list가 실제로 적용된 경우에만 배지 표시
    if (!hasMemberDiscount) {
      return (
        <span className="text-foreground text-[16px] leading-none font-bold whitespace-nowrap">
          {price.calculated_price_number.toLocaleString()}원
        </span>
      )
    }

    return (
      <>
        <div className="flex items-center gap-1 text-[13px] text-gray-400">
          <span className="shrink-0 font-bold">{memberDiscount}%</span>
          <span className="min-w-0 truncate line-through">
            {price.original_price_number.toLocaleString()}원
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-x-1 gap-y-0.5 md:flex-row md:items-center">
          <span className="text-[16px] leading-none font-bold whitespace-nowrap text-black">
            {price.calculated_price_number.toLocaleString()}원
          </span>

          <ProductMembershipBadge
            size="sm"
            label="멤버십 할인가"
            className="shrink-0"
          />
        </div>
      </>
    )
  }

  // 비멤버십 - 할인 없으면 단순 가격만
  if (!hasMetadataDiscount) {
    return (
      <span className="text-foreground text-[15px] font-bold whitespace-nowrap">
        {price.original_price_number.toLocaleString()}원
      </span>
    )
  }

  const membershipSavings = price.original_price_number - membershipPrice

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1 text-[13px] text-gray-400">
          <span className="shrink-0 font-bold">{metadataDiscount}%</span>
          <span className="min-w-0 truncate line-through">
            {price.original_price_number.toLocaleString()}원
          </span>
        </div>
        <div className="flex flex-col gap-0.5 text-[#ffa500]">
          <ProductMembershipBadge size="sm" label="멤버십 할인가" />
          <span className="text-[15px] font-bold whitespace-nowrap">
            {membershipPrice.toLocaleString()}원
          </span>
          <span className="hidden text-[11px] font-medium md:block">
            가입 시 {membershipSavings.toLocaleString()}원 절약
          </span>
        </div>
      </div>
    </>
  )
}
