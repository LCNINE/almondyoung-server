import { ArrowLeft, Eye, MoreHorizontal, Redo2, Undo2 } from "lucide-react"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { leaveEditor, useOrderHint } from "../editor-header"

const ICON_BUTTON =
  "flex size-11 shrink-0 items-center justify-center rounded text-[#20232A] disabled:opacity-30"

export function MobileHeader({
  editor,
  onMore,
}: {
  editor: AlmondEditor
  onMore: () => void
}) {
  const t = useTranslations("almondEditor")
  const m = useTranslations("almondEditor.mobile")
  const { history, future, undo, redo, side, setPreviewSide, setPreview } =
    editor
  const hint = useOrderHint(true)

  return (
    <header
      data-testid="mobile-header"
      className="relative flex h-[52px] shrink-0 items-center border-b bg-white px-1 text-xs shadow-sm"
    >
      <button
        type="button"
        aria-label={m("exit")}
        onClick={() =>
          leaveEditor(editor.dirty, editor.confirm, t("confirm.leave"))
        }
        className={ICON_BUTTON}
      >
        <ArrowLeft size={20} />
      </button>
      <button
        type="button"
        aria-label={m("undo")}
        disabled={!history.length}
        onClick={undo}
        className={ICON_BUTTON}
      >
        <Undo2 size={20} />
      </button>
      <button
        type="button"
        aria-label={m("redo")}
        disabled={!future.length}
        onClick={redo}
        className={ICON_BUTTON}
      >
        <Redo2 size={20} />
      </button>
      <div className="flex-1" />
      <button
        type="button"
        aria-label={m("preview")}
        onClick={() => {
          setPreviewSide(side)
          setPreview(true)
        }}
        className={ICON_BUTTON}
      >
        <Eye size={20} />
      </button>
      <button
        type="button"
        aria-label={m("more")}
        onClick={onMore}
        className={ICON_BUTTON}
      >
        <MoreHorizontal size={20} />
      </button>
      <button
        type="button"
        onClick={() => {
          hint.dismiss()
          editor.complete()
        }}
        className="ml-1 h-11 shrink-0 rounded-lg bg-[#303030] px-4 text-[14px] font-bold text-white"
      >
        {m("order")}
      </button>
      {hint.open && (
        <div
          role="status"
          className="absolute top-full right-2 z-30 mt-2 flex w-[300px] max-w-[calc(100vw-32px)] flex-col gap-1.5 rounded-xl bg-[#20232a] px-4 py-3.5 text-white shadow-[0_8px_24px_rgba(0,0,0,0.18)]"
        >
          <strong className="text-sm">{t("orderHint.title")}</strong>
          <p className="text-[13px] leading-relaxed text-slate-200">
            {t("orderHint.body")}
          </p>
          <button
            type="button"
            onClick={hint.dismiss}
            className="-mr-2 -mb-2 min-h-11 self-end px-2 text-xs underline"
          >
            {t("orderHint.dismiss")}
          </button>
        </div>
      )}
    </header>
  )
}
