import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { notFound } from "next/navigation"
import { BetaBadge } from "@/domains/beautytop/flow/parts/beta-badge"
import { BottomBar, BottomButton } from "@/domains/beautytop/flow/parts/bottom-button"
import { FlowFrame } from "@/domains/beautytop/flow/parts/flow-frame"
import { FlowHeader, HeaderLink } from "@/domains/beautytop/flow/parts/flow-header"
import { FlowRow } from "@/domains/beautytop/flow/parts/flow-row"
import { SlotNumber } from "@/domains/beautytop/flow/parts/slot-number"
import styles from "@/domains/beautytop/flow/parts/flow.module.css"
import {
  OPENING_CATEGORIES,
  OPENING_SIDO,
  isOpeningArea,
  openingPath,
} from "@/lib/beautytop/opening-areas"
import { getOpeningData } from "@/lib/beautytop/opening-data"
import { FIXED_CATEGORIES } from "@/lib/constants/categories"
import { NOINDEX } from "@/lib/seo"
import { cn } from "@/lib/utils"

interface PageProps {
  params: Promise<{ countryCode: string; gugun: string; category: string }>
}

function decode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

async function resolveArea(params: PageProps["params"]) {
  const { countryCode, gugun: rawGugun, category: rawCategory } = await params
  const gugun = decode(rawGugun)
  const category = decode(rawCategory)
  // Outside the fixed list there is no page: a crawler must not be able to widen the set of
  // areas the server asks the source about.
  if (!isOpeningArea(gugun, category)) notFound()

  return { countryCode, gugun, category }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { countryCode, gugun, category } = await resolveArea(params)
  const t = await getTranslations("beautytop.opening")
  const data = await getOpeningData(gugun, category)

  return {
    title: t("metaTitle", { gugun, category }),
    description: t("metaDescription", { sido: OPENING_SIDO, gugun, category }),
    alternates: { canonical: `/${countryCode}${openingPath(gugun, category)}` },
    // Without numbers the page is only a pause notice; keep that out of the index.
    ...(data ? {} : { robots: NOINDEX }),
  }
}

const pickerHref = (params: Record<string, string>) =>
  `/beautytop/opening?${new URLSearchParams(params).toString()}`

export default async function OpeningPage({ params }: PageProps) {
  const { gugun, category } = await resolveArea(params)
  const t = await getTranslations("beautytop.opening")
  const data = await getOpeningData(gugun, category)
  const storeCategories = OPENING_CATEGORIES[category].flatMap(
    (key) => FIXED_CATEGORIES.find((c) => c.key === key) ?? []
  )
  const others = (data?.otherCategories ?? [])
    .filter((c) => c.category !== category)
    .slice(0, 3)
    .map((c) => `${c.category} ${t("places", { count: c.shops })}`)
    .join(" · ")

  return (
    <FlowFrame>
      <FlowHeader
        brand
        right={
          <HeaderLink href={pickerHref({ category, gugun })}>
            {t("changeArea")}
          </HeaderLink>
        }
      />
      <div className="px-5 pt-2">
        <section
          className={cn(
            styles.rise,
            "flex flex-col gap-[6px] rounded-[24px] bg-[#f2f4f6] px-6 py-7"
          )}
        >
          <h1 className="m-0 flex items-center gap-2 text-[17px] font-bold">
            {t("resultTitle", { gugun, category })}
            <BetaBadge />
          </h1>
          {data ? (
            <>
              <span className="text-[17px] text-[#4e5968]">{t("nowLabel")}</span>
              <span className="text-[60px] leading-[68px] font-extrabold text-[#1b64da]">
                <SlotNumber value={data.shops} />
                <span className="text-[32px]">{t("placeUnit")}</span>
              </span>
              {data.opened !== null && (
                <span className="pt-[6px] text-[16px] leading-6">
                  {data.opened > 0
                    ? t("openedYear", { count: data.opened })
                    : t("openedNone")}
                </span>
              )}
            </>
          ) : (
            <p className="m-0 pt-[6px] text-[16px] leading-6 text-[#4e5968]">
              {t("unavailable")}
            </p>
          )}
        </section>
      </div>
      <div className="flex flex-col pt-3">
        <FlowRow
          href={pickerHref({ gugun })}
          title={t("rowOthers", { gugun })}
          sub={others || undefined}
          delay={150}
        />
        {storeCategories.length > 0 && (
          <FlowRow
            href={`/category/${storeCategories[0].handle}`}
            title={t("nextTitle")}
            sub={t("materials", {
              name: storeCategories.map((c) => c.name).join(" · "),
            })}
            delay={240}
          />
        )}
        <FlowRow
          href={pickerHref({ category })}
          title={t("elsewhere", { category })}
          sub={t("elsewhereSub")}
          delay={330}
        />
      </div>
      <div className="mt-auto">
        <p className="m-0 px-6 pt-4 text-[13px] leading-5 text-[#4e5968]">
          {t("note")}
        </p>
        <BottomBar>
          <BottomButton href="/beautytop">{t("toRank")}</BottomButton>
        </BottomBar>
      </div>
    </FlowFrame>
  )
}
