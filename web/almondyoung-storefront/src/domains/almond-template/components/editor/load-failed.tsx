import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../hooks/use-almond-editor"

export function LoadFailed({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor")
  if (editor.mode !== "customer" || !editor.loadFailed) return null

  return (
    <div
      role="alert"
      className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-4 bg-white/85"
    >
      <p className="text-[16px] font-semibold text-[#1a1c20]">
        {t("loadFailed.title")}
      </p>
      <button
        type="button"
        onClick={editor.retryLoad}
        className={`bg-ink rounded-lg px-4 py-2.5 text-[15px] font-semibold text-white ${editor.compact ? "min-h-11" : ""}`}
      >
        {t("loadFailed.retry")}
      </button>
    </div>
  )
}
