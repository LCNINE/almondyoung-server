import { CheckCircle2 } from "lucide-react"
import { useTranslations } from "next-intl"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { Button } from "@/components/ui/button"

export function ReportDone({ onAgain }: { onAgain: () => void }) {
  const t = useTranslations("privacyIncidentReport.done")

  return (
    <div
      role="status"
      className="flex flex-col items-center gap-4 py-12 text-center"
    >
      <CheckCircle2 className="text-primary size-12" aria-hidden />
      <h2 className="text-foreground text-xl font-bold">{t("title")}</h2>
      <p className="text-muted-foreground text-sm">{t("body")}</p>
      <div className="mt-2 flex gap-3">
        <Button type="button" variant="outline" onClick={onAgain}>
          {t("again")}
        </Button>
        <Button asChild>
          <LocalizedClientLink href="/">{t("home")}</LocalizedClientLink>
        </Button>
      </div>
    </div>
  )
}
