import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { SiteBreadcrumb } from "@/components/shared/site-breadcrumb"
import { InteriorAreaSheet } from "@/domains/interior/components/interior-area-sheet"
import {
  InteriorFilterRow,
  type InteriorFilterOption,
} from "@/domains/interior/components/interior-filter-row"
import { InteriorQuoteBanner } from "@/domains/interior/components/interior-quote-banner"
import { InteriorTourCard } from "@/domains/interior/components/interior-tour-card"
import {
  buildInteriorListView,
  toAreaBand,
  toInteriorTour,
  type InteriorListSelection,
} from "@/domains/interior/tours"
import {
  listInteriorTourCategories,
  listPublicInteriorTours,
} from "@/lib/api/pim/interior-tours"
import { cn } from "@/lib/utils"

interface PageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ category?: string; area?: string }>
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { countryCode } = await params
  const t = await getTranslations("interior")

  return {
    title: t("title"),
    description: t("subtitle"),
    alternates: { canonical: `/${countryCode}/interior` },
  }
}

function toHref({ categoryId, areaBand }: InteriorListSelection): string {
  const query = new URLSearchParams()

  if (categoryId) query.set("category", categoryId)
  if (areaBand) query.set("area", areaBand)

  const search = query.toString()

  return search ? `/interior?${search}` : "/interior"
}

export default async function InteriorPage({ searchParams }: PageProps) {
  const [query, t, tourDtos, categoryDtos] = await Promise.all([
    searchParams,
    getTranslations("interior"),
    listPublicInteriorTours().catch(() => null),
    listInteriorTourCategories().catch(() => null),
  ])

  const selection: InteriorListSelection = {
    categoryId: query.category,
    areaBand: toAreaBand(query.area),
  }
  const allTours = tourDtos?.map(toInteriorTour) ?? null
  const quoteTour = allTours?.find((tour) => tour.acceptsQuotes)
  const { tours, categories, areaBands, empty } = buildInteriorListView(
    allTours,
    categoryDtos,
    selection
  )
  const picked = Boolean(selection.categoryId || selection.areaBand)

  // 이미 고른 항목을 다시 누르면 그 조건만 풀린다
  const categoryOptions: InteriorFilterOption[] = categories.map((item) => {
    const active = item.id === selection.categoryId

    return {
      key: item.id,
      label: item.name,
      count: item.count,
      href: toHref({ ...selection, categoryId: active ? undefined : item.id }),
      active,
    }
  })
  const areaOptions: InteriorFilterOption[] = areaBands.map((item) => {
    const active = item.id === selection.areaBand

    return {
      key: item.id,
      label: t(`areaBands.${item.id}`),
      count: item.count,
      href: toHref({ ...selection, areaBand: active ? undefined : item.id }),
      active,
    }
  })

  const tabs = [
    {
      key: "all",
      label: t("allTab"),
      href: toHref({ areaBand: selection.areaBand }),
      active: !selection.categoryId,
    },
    ...categories.map((item) => ({
      key: item.id,
      label: item.name,
      href: toHref({ ...selection, categoryId: item.id }),
      active: item.id === selection.categoryId,
    })),
  ]
  const pickedArea = areaOptions.find((option) => option.active)

  return (
    <div className="container mx-auto max-w-[1280px] px-4 pt-6 pb-16 xl:px-8">
      <SiteBreadcrumb className="mb-4" items={[{ label: t("title") }]} />

      <h1 className="text-foreground text-[22px] leading-tight font-bold xl:text-[26px]">
        {t("title")}
      </h1>
      <p className="text-muted-foreground mt-2 mb-5 text-[14px]">
        {t("subtitle")}
      </p>

      {quoteTour && <InteriorQuoteBanner tour={quoteTour} />}

      {empty === "all" ? (
        <p className="text-muted-foreground py-20 text-center text-[14px]">
          {t("emptyAll")}
        </p>
      ) : (
        <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-8">
          <nav className="hidden md:sticky md:top-6 md:block">
            <div className="border-border-muted flex items-baseline border-b pb-3">
              <p className="text-foreground text-[16px] font-bold">
                {t("filterTitle")}
              </p>
              {picked && (
                <LocalizedClientLink
                  href={toHref({})}
                  scroll={false}
                  className="text-ink ml-auto text-[13px] underline"
                >
                  {t("clearAll")}
                </LocalizedClientLink>
              )}
            </div>
            <p className="text-muted-foreground mt-5 mb-1 text-[13px] font-bold">
              {t("filterLabel")}
            </p>
            <ul aria-label={t("filterLabel")}>
              {categoryOptions.map((option) => (
                <InteriorFilterRow key={option.key} option={option} />
              ))}
            </ul>
            <p className="text-muted-foreground mt-5 mb-1 text-[13px] font-bold">
              {t("areaLabel")}
            </p>
            <ul aria-label={t("areaLabel")}>
              {areaOptions.map((option) => (
                <InteriorFilterRow key={option.key} option={option} />
              ))}
            </ul>
          </nav>

          <div>
            <nav
              aria-label={t("filterLabel")}
              className="border-border-muted -mx-4 flex gap-5 overflow-x-auto border-b px-4 md:hidden"
            >
              {tabs.map((tab) => (
                <LocalizedClientLink
                  key={tab.key}
                  href={tab.href}
                  scroll={false}
                  aria-current={tab.active ? "page" : undefined}
                  className={cn(
                    "flex h-11 shrink-0 items-center text-[15px] whitespace-nowrap",
                    tab.active
                      ? "text-foreground font-bold shadow-[inset_0_-3px_0_var(--primary)]"
                      : "text-muted-foreground font-medium"
                  )}
                >
                  {tab.label}
                </LocalizedClientLink>
              ))}
            </nav>

            <div className="mt-3.5 mb-3 flex items-center md:mt-0 md:mb-4">
              {tours.length > 0 && (
                <p className="text-ink text-[14px]">
                  {t.rich("count", {
                    count: tours.length,
                    strong: (chunks) => (
                      <strong className="text-foreground">{chunks}</strong>
                    ),
                  })}
                </p>
              )}
              <div className="ml-auto md:hidden">
                <InteriorAreaSheet
                  title={t("areaLabel")}
                  triggerLabel={pickedArea?.label ?? t("areaLabel")}
                  options={areaOptions}
                  clearHref={
                    pickedArea
                      ? toHref({ categoryId: selection.categoryId })
                      : undefined
                  }
                  clearLabel={t("clearAll")}
                  ctaLabel={t("showCount", { count: tours.length })}
                />
              </div>
            </div>

            {tours.length > 0 ? (
              <ul className="grid grid-cols-2 gap-3 md:gap-5 xl:grid-cols-3">
                {tours.map((item, index) => (
                  <li key={item.id}>
                    <InteriorTourCard
                      tour={item}
                      areaLabel={
                        item.areaBand ? t(`areaBands.${item.areaBand}`) : null
                      }
                      ctaLabel={t("cta")}
                      priority={index < 4}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-muted-foreground flex flex-col items-center gap-3 py-20 text-[14px]">
                <p>{t("empty")}</p>
                {picked && (
                  <LocalizedClientLink
                    href={toHref({})}
                    scroll={false}
                    className="border-border hover:border-foreground rounded-full border px-4 py-1.5 text-[13px]"
                  >
                    {t("clear")}
                  </LocalizedClientLink>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
