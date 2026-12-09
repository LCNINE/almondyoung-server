import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { OrderChoiceLine } from "../order-choice-line"

const SEGMENT = "h-11 rounded-full px-4 text-[14px] font-semibold"

export function StatusPill({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const {
    design,
    side,
    setSide,
    hasBack,
    removedBack,
    restoreBack,
    setSelectedId,
    zoom,
    zoomReset,
  } = editor
  const sides = hasBack ? (["front", "back"] as const) : (["front"] as const)

  return (
    <div
      data-testid="status-pill"
      className="absolute bottom-3 left-1/2 z-10 flex h-12 -translate-x-1/2 items-center gap-1 rounded-full bg-white px-0.5 whitespace-nowrap shadow"
    >
      {sides.map((item) => {
        const removed = item === "back" && !!removedBack
        const active = side === item && !removed

        return (
          <button
            key={item}
            type="button"
            aria-pressed={active}
            onClick={() => {
              if (removed) return restoreBack()
              setSide(item)
              setSelectedId(null)
            }}
            className={`${SEGMENT} ${active ? "bg-[#20232A] text-white" : "text-[#555d6d]"} ${removed ? "opacity-50" : ""}`}
          >
            {t(item)}
          </button>
        )
      })}
      <span className="px-3 text-[13px] text-[#555d6d]">
        {t("size", { width: design.widthMm, height: design.heightMm })}
      </span>
      <OrderChoiceLine editor={editor} className="max-w-[40vw] px-2" />
      {zoom !== 1 && (
        <button
          type="button"
          onClick={zoomReset}
          className="h-11 rounded-full bg-[#f1f2f4] px-4 text-[14px] font-semibold text-[#20232A]"
        >
          {t("fit")}
        </button>
      )}
    </div>
  )
}
