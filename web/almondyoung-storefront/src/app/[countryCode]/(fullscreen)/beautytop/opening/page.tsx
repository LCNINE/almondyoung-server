import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { FlowFrame } from "@/domains/beautytop/flow/parts/flow-frame"
import { OpeningPickStep } from "@/domains/beautytop/flow/screens/opening-pick-step"
import {
  OPENING_CATEGORY_KEYS,
  OPENING_GUGUN,
  type OpeningCategory,
} from "@/lib/beautytop/opening-areas"

interface PageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ category?: string | string[]; gugun?: string | string[] }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { countryCode } = await params
  const t = await getTranslations("beautytop.opening")

  return {
    title: t("indexTitle"),
    description: t("indexDescription"),
    alternates: { canonical: `/${countryCode}/beautytop/opening` },
  }
}

const pickCategory = (value: unknown): OpeningCategory =>
  OPENING_CATEGORY_KEYS.find((key) => key === value) ?? OPENING_CATEGORY_KEYS[0]

const pickGugun = (value: unknown) =>
  OPENING_GUGUN.find((name) => name === value) ?? null

// Choosing only: no source data is read here, so this page costs nothing upstream.
export default async function OpeningIndexPage({ searchParams }: PageProps) {
  const { category, gugun } = await searchParams

  return (
    <FlowFrame>
      <OpeningPickStep
        initialCategory={pickCategory(category)}
        initialGugun={pickGugun(gugun)}
      />
    </FlowFrame>
  )
}
