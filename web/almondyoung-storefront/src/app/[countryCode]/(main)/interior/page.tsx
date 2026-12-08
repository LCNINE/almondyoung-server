import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { SiteBreadcrumb } from "@/components/shared/site-breadcrumb"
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

interface FilterOption {
  key: string
  label: string
  count: number
  href: string
  active: boolean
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

function FilterLink({
  option,
  className,
}: {
  option: FilterOption
  className: string
}) {
  return (
    <LocalizedClientLink
      href={option.href}
      scroll={false}
      aria-current={option.active ? "page" : undefined}
      className={className}
    >
      {option.label}
      <span className="ml-auto pl-2 text-[12px] opacity-60">
        {option.count}
      </span>
    </LocalizedClientLink>
  )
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
  const { tours, total, categories, areaBands, empty } = buildInteriorListView(
    tourDtos?.map(toInteriorTour) ?? null,
    categoryDtos,
    selection
  )
  const picked = Boolean(selection.categoryId || selection.areaBand)

  // 이미 고른 항목을 다시 누르면 그 조건만 풀린다
  const allOption: FilterOption = {
    key: "all",
    label: t("allStores"),
    count: total,
    href: toHref({}),
    active: !picked,
  }
  const categoryOptions: FilterOption[] = categories.map((item) => {
    const active = item.id === selection.categoryId

    return {
      key: item.id,
      label: item.name,
      count: item.count,
      href: toHref({ ...selection, categoryId: active ? undefined : item.id }),
      active,
    }
  })
  const areaOptions: FilterOption[] = areaBands.map((item) => {
    const active = item.id === selection.areaBand

    return {
      key: item.id,
      label: t(`areaBands.${item.id}`),
      count: item.count,
      href: toHref({ ...selection, areaBand: active ? undefined : item.id }),
      active,
    }
  })

  const sideItem = (option: FilterOption) => {
    const none = option.count === 0 && !option.active

    return (
      <li key={option.key}>
        <LocalizedClientLink
          href={option.href}
          scroll={false}
          aria-current={option.active ? "page" : undefined}
          className={cn(
            "flex h-9 items-center gap-2.5 text-[14px] hover:underline",
            option.active
              ? "text-foreground font-bold"
              : none
                ? "text-[#b0b3ba]"
                : "text-ink"
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "bg-background size-[18px] shrink-0 rounded-full",
              option.active
                ? "border-primary border-[6px]"
                : "border-border border-[1.5px]"
            )}
          />
          {option.label}
          <span
            className={cn(
              "ml-auto pl-2 text-[13px]",
              option.active
                ? "text-ink font-medium"
                : none
                  ? "font-normal text-[#b0b3ba]"
                  : "text-muted-foreground font-normal"
            )}
          >
            {option.count}
          </span>
        </LocalizedClientLink>
      </li>
    )
  }
  const chip = (option: FilterOption) => (
    <FilterLink
      key={option.key}
      option={option}
      className={cn(
        "flex h-9 shrink-0 items-center rounded-full border px-4 text-[14px] whitespace-nowrap transition-colors",
        option.active
          ? "border-foreground bg-foreground text-background font-bold"
          : "border-border text-muted-foreground hover:border-foreground"
      )}
    />
  )

  return (
    <div className="container mx-auto max-w-[1280px] px-4 pt-6 pb-16 xl:px-8">
      <SiteBreadcrumb className="mb-4" items={[{ label: t("title") }]} />

      <h1 className="text-foreground text-[22px] leading-tight font-bold xl:text-[26px]">
        {t("title")}
      </h1>
      <p className="text-muted-foreground mt-2 mb-5 text-[14px]">
        {t("subtitle")}
      </p>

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
              {categoryOptions.map(sideItem)}
            </ul>
            <p className="text-muted-foreground mt-5 mb-1 text-[13px] font-bold">
              {t("areaLabel")}
            </p>
            <ul aria-label={t("areaLabel")}>{areaOptions.map(sideItem)}</ul>
          </nav>

          <div>
            <div className="mb-4 flex flex-col gap-2 md:hidden">
              <nav
                aria-label={t("filterLabel")}
                className="-mx-4 flex gap-2 overflow-x-auto px-4"
              >
                {[allOption, ...categoryOptions].map(chip)}
              </nav>
              <nav
                aria-label={t("areaLabel")}
                className="-mx-4 flex gap-2 overflow-x-auto px-4"
              >
                {areaOptions.map(chip)}
              </nav>
            </div>

            {tours.length > 0 && (
              <p className="text-ink mb-4 text-[14px]">
                {t.rich("count", {
                  count: tours.length,
                  strong: (chunks) => (
                    <strong className="text-foreground">{chunks}</strong>
                  ),
                })}
              </p>
            )}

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
