import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"

export function ResumeDialog({ editor }: { editor: AlmondEditor }) {
  const { acceptResume, declineResume } = editor
  const t = useTranslations("almondEditor")

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("resume.title")}
      className="absolute inset-0 z-30 flex items-start justify-center overflow-y-auto bg-black/40 p-4 md:items-center"
    >
      <div className="w-[480px] max-w-[95vw] bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-lg font-bold">{t("resume.title")}</h2>
        <p className="text-sm text-slate-600">{t("resume.body")}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="border px-3 py-2" onClick={declineResume}>
            {t("resume.restart")}
          </button>
          <button
            autoFocus
            className="bg-[#20232A] px-4 py-2 text-white"
            onClick={acceptResume}
          >
            {t("resume.continue")}
          </button>
        </div>
      </div>
    </div>
  )
}
