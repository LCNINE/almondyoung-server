import { getTranslations } from "next-intl/server"
import { ReportForm } from "@/domains/privacy-incident-report/components/report-form"
import { getSEOTags } from "@/lib/seo"

export async function generateMetadata() {
  const t = await getTranslations("privacyIncidentReport")
  return getSEOTags({
    title: t("metaTitle"),
    openGraph: {},
    extraTags: {},
  })
}

// 로그인 없이 열린다 — 안내 문자를 받은 분 중에는 지금 로그인하지 못하는 분이 있다.
export default async function PrivacyIncidentReportPage() {
  const t = await getTranslations("privacyIncidentReport")

  return (
    <div className="mx-auto w-full max-w-[640px] px-4 py-8 md:py-12">
      <h1 className="text-foreground text-2xl font-bold md:text-3xl">
        {t("title")}
      </h1>
      <div className="text-muted-foreground mt-4 space-y-2 text-sm leading-6">
        <p className="text-foreground">{t("intro.target")}</p>
        <p>{t("intro.cause")}</p>
        <p>{t("intro.phishing")}</p>
        <p>{t("intro.support")}</p>
      </div>
      <div className="border-border mt-8 border-t pt-8">
        <ReportForm />
      </div>
    </div>
  )
}
