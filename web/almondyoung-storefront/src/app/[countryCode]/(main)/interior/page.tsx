import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { SiteBreadcrumb } from "@/components/shared/site-breadcrumb"
import { InteriorTourCard } from "@/domains/interior/components/interior-tour-card"
import { toInteriorTour } from "@/domains/interior/tours"
import {
  listInteriorTourCategories,
  listPublicInteriorTours,
} from "@/lib/api/pim/interior-tours"
import { cn } from "@/lib/utils"

interface PageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ category?: string }>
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

export default async function InteriorPage({ searchParams }: PageProps) {
  const [{ category }, t, tourDtos, categories] = await Promise.all([
    searchParams,
    getTranslations("interior"),
    listPublicInteriorTours().catch(() => []),
    listInteriorTourCategories().catch(() => []),
  ])
  const allTours = tourDtos.map(toInteriorTour)
  const tours = category
    ? allTours.filter((item) => item.categoryId === category)
    : allTours
  const filters = allTours.length > 0 ? categories : []

  return (
    <div className="container mx-auto max-w-[1280px] px-4 pt-6 pb-16 xl:px-8">
      <SiteBreadcrumb className="mb-4" items={[{ label: t("title") }]} />

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <h1 className="text-foreground text-[22px] leading-tight font-bold xl:text-[26px]">
          {t("title")}
        </h1>

        <nav aria-label={t("filterLabel")} className="flex flex-wrap gap-2">
          {[{ id: null, name: t("all") }, ...filters].map((item) => (
            <LocalizedClientLink
              key={item.id ?? "all"}
              href={item.id ? `/interior?category=${item.id}` : "/interior"}
              scroll={false}
              aria-current={item.id === (category ?? null) ? "page" : undefined}
              className={cn(
                "flex h-9 items-center rounded-full border px-4 text-[14px] transition-colors xl:h-10 xl:px-5",
                item.id === (category ?? null)
                  ? "border-foreground bg-foreground text-background font-bold"
                  : "border-border text-muted-foreground hover:border-foreground"
              )}
            >
              {item.name}
            </LocalizedClientLink>
          ))}
        </nav>
      </div>

      <p className="text-muted-foreground mt-2 mb-5 text-[14px]">
        {t("subtitle")}
      </p>

      {tours.length > 0 ? (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
          {tours.map((item, index) => (
            <li key={item.id}>
              <InteriorTourCard
                tour={item}
                ctaLabel={t("cta")}
                priority={index < 4}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground py-20 text-center text-[14px]">
          {allTours.length > 0 ? t("empty") : t("emptyAll")}
        </p>
      )}
    </div>
  )
}
