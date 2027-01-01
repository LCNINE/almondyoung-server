import { CategoryDropdown } from "@/components/category/dropdown"
import { ScrollRow } from "@/components/shared/scroll-row"
import { CategoryThumbnail } from "@/domains/category/components/category-thumbnail"
import { listMenuCategoriesCached } from "@/lib/data/category"
import { FIXED_CATEGORIES } from "@/lib/constants/categories"
import { getInterestCategoryKeys } from "@/lib/data/cookies"
import type { MenuCategory } from "@/domains/category/utils/menu-category"
import { cn } from "@/lib/utils"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { ChartNoAxesColumn } from "lucide-react"
import { getTranslations } from "next-intl/server"
import Image from "next/image"
import {
  ALMOND_TEMPLATE_IMAGE_URL,
  ALMOND_YOUNG_PLAY_IMAGE_URL,
  ALMOND_YOUNG_PLAY_URL,
  BEAUTY_EXAM_IMAGE_URL,
  BEAUTY_EXAM_URL,
  CATEGORY_ICON_URLS,
  DABEAU_IMAGE_URL,
  DABEAU_URL,
  INTERIOR_HREF,
  INTERIOR_IMAGE_URL,
} from "@/components/layout/header/header-links"
import {
  MobileQuickLinks,
  type MobileQuickLinkItem,
} from "./mobile-quick-links"

type QuickLink = {
  label: string
  displayLabel?: string
  href: string
  imageUrl: string | null
  external?: boolean
  isNew?: boolean
  imageClassName?: string
  imageWrapClassName?: string
}

type CategoryQuickLink = {
  key: string
  label: string
  href: string
  imageUrl: string | null
}

export async function HomeQuickLinks({
  variant = "home",
}: {
  variant?: "home" | "desktopHeader"
}) {
  const tCategories = await getTranslations("categories")
  const tQuickLinks = await getTranslations("header.quickLinks")
  const tUtility = await getTranslations("header.utility")
  const interestKeys = await getInterestCategoryKeys()
  const interestKeySet = new Set(interestKeys)
  let dropdownCategories: MenuCategory[] = []

  try {
    dropdownCategories = await listMenuCategoriesCached()
  } catch (error) {
    console.error("[HomeQuickLinks] Failed to load dropdown categories:", error)
  }

  const orderedInterest = interestKeys
    .map((key) => FIXED_CATEGORIES.find((category) => category.key === key))
    .filter((category): category is (typeof FIXED_CATEGORIES)[number] =>
      Boolean(category)
    )

  const orderedCategories = [
    ...orderedInterest,
    ...FIXED_CATEGORIES.filter((category) => !interestKeySet.has(category.key)),
  ]

  const externalLinks: QuickLink[] = [
    {
      label: "아몬드영 플레이",
      displayLabel: "아몬드영\n플레이",
      href: ALMOND_YOUNG_PLAY_URL,
      imageUrl: ALMOND_YOUNG_PLAY_IMAGE_URL,
      external: true,
      imageClassName: "object-contain p-2.5",
      imageWrapClassName: "bg-[#4f4a44]",
    },
    {
      label: "예약관리어플",
      displayLabel: "예약관리어플",
      href: DABEAU_URL,
      imageUrl: DABEAU_IMAGE_URL,
      external: true,
      imageClassName: "object-contain p-2.5",
      imageWrapClassName: "bg-white",
    },
    {
      label: "미용필기시험",
      displayLabel: "미용필기시험",
      href: BEAUTY_EXAM_URL,
      imageUrl: BEAUTY_EXAM_IMAGE_URL,
      external: true,
      imageClassName: "object-contain p-2.5",
      imageWrapClassName: "bg-white",
    },
    {
      label: tQuickLinks("beautytop"),
      href: "/beautytop",
      imageUrl: null,
      isNew: true,
      imageWrapClassName: "bg-header-background",
    },
    {
      label: tQuickLinks("interior"),
      href: INTERIOR_HREF,
      imageUrl: INTERIOR_IMAGE_URL,
      imageClassName: "object-contain",
      imageWrapClassName: "bg-white",
    },
  ]

  const categoryLinks: CategoryQuickLink[] = [
    ...orderedCategories.map((category) => ({
      key: category.key,
      label: tCategories(category.key),
      href: `/category/${category.handle}`,
      imageUrl: CATEGORY_ICON_URLS[category.key] ?? null,
    })),
    {
      key: "shop-trade",
      label: tCategories("shop-trade"),
      href: "/shop-trade",
      imageUrl: CATEGORY_ICON_URLS["shop-trade"] ?? null,
    },
  ]
  const isDesktopHeader = variant === "desktopHeader"
  // 드롭다운 1칸 + 링크 전부를 한 줄에 둔다
  const desktopColumnCount = 1 + externalLinks.length + categoryLinks.length
  const mobileItems: MobileQuickLinkItem[] = [
    ...externalLinks,
    {
      label: tUtility("almondTemplate"),
      href: "/almond-template/landing",
      imageUrl: ALMOND_TEMPLATE_IMAGE_URL,
    },
    ...categoryLinks.map((link) => ({
      ...link,
      external: false,
    })),
  ]

  const linkItems = (
    <>
      {externalLinks.map((link) => (
        <ExternalQuickLink
          key={`${link.label}-${link.href}`}
          link={link}
          compact={isDesktopHeader}
        />
      ))}

      {categoryLinks.map((link) => (
        <CategoryThumbnail
          key={`${link.label}-${link.href}`}
          name={link.label}
          href={link.href}
          imageUrl={link.imageUrl}
          sizes={isDesktopHeader ? "24px" : "(min-width: 768px) 78px, 54px"}
          className={cn(
            "justify-self-center rounded-lg px-0.5 py-1 transition-opacity hover:opacity-90",
            isDesktopHeader
              ? "w-auto min-w-max flex-row gap-1.5 text-xs [&>div]:h-5 [&>div]:w-5 [&>span]:min-h-0 [&>span]:text-[12px] [&>span]:font-medium [&>span]:text-white/85 group-data-scrolled/header:[&>span]:text-white hover:[&>span]:text-white"
              : "w-full max-w-[54px] xl:max-w-[78px]"
          )}
        />
      ))}
    </>
  )

  // 데스크톱 헤더
  if (isDesktopHeader) {
    return (
      <nav aria-label={tQuickLinks("ariaLabel")} className="text-white">
        <ScrollRow
          labels={{ prev: tQuickLinks("prev"), next: tQuickLinks("next") }}
          className="grid auto-cols-max grid-flow-col items-center gap-5 px-0.5"
        >
          {linkItems}
        </ScrollRow>
      </nav>
    )
  }

  return (
    <section className="w-full border-b border-gray-100 bg-white xl:bg-[#fbfaf8]">
      <div className="container mx-auto max-w-[1280px] px-3.5 py-4 xl:px-[32px] xl:py-5">
        <div className="relative">
          <MobileQuickLinks items={mobileItems} />

          <nav
            aria-label={tQuickLinks("ariaLabel")}
            className="scrollbar-hide hidden overflow-x-auto px-0.5 xl:grid xl:auto-cols-auto xl:grid-flow-row xl:grid-rows-none xl:gap-x-5 xl:gap-y-5 xl:overflow-visible xl:pb-0"
            style={{
              gridTemplateColumns: `repeat(${desktopColumnCount},minmax(0,1fr))`,
            }}
          >
            <div className="hidden w-full max-w-[78px] justify-self-center xl:block">
              <CategoryDropdown
                categories={dropdownCategories}
                variant="quickLink"
              />
            </div>

            {linkItems}
          </nav>
        </div>
      </div>
    </section>
  )
}

function ExternalQuickLink({
  link,
  compact = false,
}: {
  link: QuickLink
  compact?: boolean
}) {
  const className = cn(
    "flex min-w-0 items-center rounded-lg px-0.5 py-1 transition-opacity hover:opacity-90",
    compact
      ? "w-auto flex-row gap-1.5 text-xs text-white/85 group-data-scrolled/header:text-white hover:text-white"
      : "w-full max-w-[54px] flex-col gap-2 justify-self-center md:max-w-[78px]"
  )
  const content = (
    <>
      <span className={cn("relative", !compact && "block w-full")}>
        <span
          className={cn(
            "relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-gray-100 shadow-sm",
            compact && "h-6 w-6 rounded-full border-0 bg-white/95 shadow-none",
            link.imageWrapClassName ?? "bg-gray-100",
            compact && !link.imageUrl && "bg-transparent"
          )}
        >
          {link.imageUrl ? (
            <Image
              src={link.imageUrl}
              alt={link.label}
              fill
              sizes={compact ? "24px" : "(min-width: 768px) 78px, 54px"}
              className={cn(
                "rounded-[inherit] object-cover",
                link.imageClassName,
                compact && "object-contain p-1"
              )}
            />
          ) : (
            <ChartNoAxesColumn
              aria-hidden
              className={cn(
                "text-white",
                compact ? "h-3.5 w-3.5" : "h-1/2 w-1/2"
              )}
            />
          )}
        </span>
        {link.isNew && <NewBadge compact={compact} />}
      </span>
      <span
        className={cn(
          "line-clamp-2 text-center leading-tight font-semibold text-gray-700",
          compact
            ? "min-h-0 text-[12px] font-medium text-current"
            : "min-h-[2.4em] text-[12px] md:text-[13px]"
        )}
      >
        {(link.displayLabel ?? link.label).split("\n").map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </span>
    </>
  )

  if (!link.external) {
    return (
      <LocalizedClientLink href={link.href} className={className}>
        {content}
      </LocalizedClientLink>
    )
  }

  return (
    <a href={link.href} target="_blank" rel="noreferrer" className={className}>
      {content}
    </a>
  )
}

export function NewBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={cn(
        "bg-primary absolute rounded-full leading-none font-bold text-white",
        compact
          ? "-top-1.5 -right-2.5 px-1 py-[2px] text-[8px]"
          : "-top-1.5 -right-1.5 px-1.5 py-1 text-[9px]"
      )}
    >
      NEW
    </span>
  )
}
