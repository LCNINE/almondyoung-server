import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { loginHref, searchPath } from "@/domains/beautytop/flow/login-href"
import { FlowFrame } from "@/domains/beautytop/flow/parts/flow-frame"
import { MissingStep } from "@/domains/beautytop/flow/screens/missing-step"
import { PickStep } from "@/domains/beautytop/flow/screens/pick-step"
import { getBeautyTopAccess } from "@/lib/beautytop/access"
import { NOINDEX } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("beautytopFlow.common")

  return { title: t("title"), robots: NOINDEX }
}

interface PageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ q?: string | string[]; missing?: string }>
}

export default async function BeautyTopSearchPage({
  params,
  searchParams,
}: PageProps) {
  const [{ countryCode }, { q, missing }, access] = await Promise.all([
    params,
    searchParams,
    getBeautyTopAccess(),
  ])
  const term = typeof q === "string" ? q.trim() : ""
  if (term.length < 2 || term.length > 40)
    redirect(`/${countryCode}/beautytop?q=${encodeURIComponent(term)}`)
  if (access === "anonymous") redirect(loginHref(countryCode, searchPath(term)))

  return (
    <FlowFrame>
      {missing ? <MissingStep q={term} /> : <PickStep q={term} />}
    </FlowFrame>
  )
}
