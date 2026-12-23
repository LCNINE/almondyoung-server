"use client"

import LocalizedClientLink from "@/components/shared/localized-client-link"
import ThumbnailImage from "@/domains/products/components/thumbnail/thumbnail-image"
import { SoldOutOverlay } from "@/components/products/sold-out-overlay"
import { useVariantTimeSale } from "@/components/providers/time-sale-provider"
import ProductPrice from "@/domains/products/components/product-card/price"
import { TimeSaleBadge } from "@/domains/products/components/product-card/time-sale-badge"
import { ProductMembershipBadge } from "@/components/shared/badges/product-membership-badge"
import { cn } from "@/lib/utils"
import { formatPrice } from "@/lib/utils/price-utils"
import { useTranslations } from "next-intl"
import type { V1CardItem } from "./v1-card-data"

export type { V1CardItem } from "./v1-card-data"

interface V1ProductCardProps {
  item: V1CardItem
  /** 썸네일 왼쪽 위 mint 태그 (예: 신상) */
  tag?: string
  /** 6칸 줄처럼 좁은 칸에서 글자를 한 단계 줄인다 */
  compact?: boolean
}

export function V1ProductCard({ item, tag, compact }: V1ProductCardProps) {
  const t = useTranslations("home.v1Card")
  const tCard = useTranslations("productCard")
  const { timeSale, membershipOnly } = useVariantTimeSale(
    item.pricedVariant && {
      id: item.pricedVariant.id,
      calculated_price: {
        calculated_price: { price_list_id: item.pricedVariant.priceListId },
      },
    },
    item.isMember
  )
  // 회원은 내는 값이 곧 멤버십가라 그대로 그리면 같은 금액이 두 번 나온다
  const topPrice =
    item.price === item.membershipPrice ? item.regularPrice : item.price

  return (
    <LocalizedClientLink
      href={`/products/${item.handle}`}
      className="group flex flex-col gap-1.5"
    >
      <div className="bg-muted relative mb-1.5 aspect-square overflow-hidden rounded-[14px] [&_img]:transition-transform [&_img]:duration-300 group-hover:[&_img]:scale-[1.03]">
        {item.imageSrc && (
          <ThumbnailImage image={item.imageSrc} size="square" />
        )}
        {item.comingSoon && <SoldOutOverlay comingSoon={item.comingSoon} />}
        {(tag || timeSale?.endsAt || item.discontinuing) && (
          <div className="absolute top-2.5 left-2.5 flex flex-col items-start gap-1">
            {timeSale?.endsAt && (
              <TimeSaleBadge
                endsAt={timeSale.endsAt}
                membershipOnly={membershipOnly}
              />
            )}
            {tag && (
              <span className="bg-mint text-ink grid h-6 place-items-center rounded-[7px] px-2 text-xs font-bold">
                {tag}
              </span>
            )}
            {item.discontinuing && (
              <span className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                {tCard(
                  item.discontinuing === "all"
                    ? "discontinuingBadge"
                    : "partialDiscontinuingBadge"
                )}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 글자 규격은 라이브 상품 카드(prodcut-card/parts/product-info)와 같게 둔다 */}
      <p
        className={cn(
          "line-clamp-1 leading-tight text-gray-600",
          compact ? "text-[13px]" : "text-[14px]"
        )}
      >
        {item.title}
      </p>

      {timeSale ? (
        <ProductPrice
          price={{
            calculated_price_number: item.price,
            original_price_number: item.regularPrice,
          }}
          // 멤버십가가 없으면 정가를 넘겨 가입 할인이 그려지지 않게 한다
          membershipPrice={item.membershipPrice ?? item.regularPrice}
          isMembership={item.isMember}
          isMembershipOnly={item.hidesMembershipPrice}
          isTimeSale
          isMembershipOnlySale={membershipOnly}
        />
      ) : (
        <>
          <p className="text-[16px] leading-none font-bold text-black tabular-nums">
            {formatPrice(topPrice)}원
          </p>

          {item.membershipPrice !== null && (
            <div className="text-primary flex flex-col gap-0.5">
              <ProductMembershipBadge size="sm" label={t("membership")} />
              <span className="text-[15px] font-bold tabular-nums">
                {formatPrice(item.membershipPrice)}원
              </span>
            </div>
          )}
        </>
      )}
    </LocalizedClientLink>
  )
}
