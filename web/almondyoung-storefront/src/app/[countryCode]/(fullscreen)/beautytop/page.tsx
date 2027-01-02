import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { FlowFrame } from "@/domains/beautytop/flow/parts/flow-frame"
import { FlowHeader } from "@/domains/beautytop/flow/parts/flow-header"
import { NameStep } from "@/domains/beautytop/flow/screens/name-step"
import { getAccessToken } from "@lib/data/cookies"

interface MetadataProps {
  params: Promise<{ countryCode: string }>
}

export async function generateMetadata({ params }: MetadataProps): Promise<Metadata> {
  const { countryCode } = await params
  const t = await getTranslations("beautytopFlow.common")

  return {
    title: t("seoTitle"),
    description: t("seoDescription"),
    alternates: { canonical: `/${countryCode}/beautytop` },
  }
}

interface PageProps {
  searchParams: Promise<{ q?: string | string[] }>
}

export default async function BeautyTopNamePage({ searchParams }: PageProps) {
  const [{ q }, token] = await Promise.all([searchParams, getAccessToken()])

  return (
    <FlowFrame>
      <FlowHeader brand />
      <NameStep
        initial={typeof q === "string" ? q.slice(0, 40) : ""}
        signedIn={!!token}
      />
    </FlowFrame>
  )
}
