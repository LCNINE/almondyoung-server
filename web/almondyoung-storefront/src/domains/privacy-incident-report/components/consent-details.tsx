import { useTranslations } from "next-intl"

const ROWS = ["items", "purpose", "retention", "provision"] as const

export function ConsentDetails() {
  const t = useTranslations("privacyIncidentReport.consent")

  return (
    <div className="bg-muted text-muted-foreground rounded-lg p-4 text-sm">
      <dl className="space-y-2">
        {ROWS.map((row) => (
          <div key={row} className="flex gap-3">
            <dt className="text-foreground w-16 shrink-0 font-medium">
              {t(`${row}Label`)}
            </dt>
            <dd>{t(row)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3">{t("refusal")}</p>
    </div>
  )
}
