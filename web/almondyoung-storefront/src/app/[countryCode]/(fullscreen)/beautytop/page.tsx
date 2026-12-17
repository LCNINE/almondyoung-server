import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { FlowFrame } from "@/domains/beautytop/flow/parts/flow-frame"
import { FlowHeader } from "@/domains/beautytop/flow/parts/flow-header"
import { NOINDEX } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("beautytopFlow.common")

  return { title: t("title"), robots: NOINDEX }
}

export default function BeautyTopNamePage() {
  return (
    <FlowFrame>
      <FlowHeader brand />
    </FlowFrame>
  )
}
