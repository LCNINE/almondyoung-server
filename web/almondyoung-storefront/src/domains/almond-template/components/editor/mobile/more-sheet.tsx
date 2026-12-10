import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { WorkNotice } from "../status-bar"
import { BottomSheet } from "./bottom-sheet"

const ROW = "flex h-12 w-full items-center text-left text-[15px] text-[#20232A]"

export function MoreSheet({
  editor,
  open,
  onClose,
}: {
  editor: AlmondEditor
  open: boolean
  onClose: () => void
}) {
  const t = useTranslations("almondEditor.mobile")
  const tAuth = useTranslations("almondEditor")
  const {
    mode,
    openLoad,
    save,
    saveAs,
    savedId,
    signedIn,
    setHelpOpen,
    noticeOpen,
    setNoticeOpen,
  } = editor
  const run = (action: () => void) => {
    action()
    onClose()
  }

  return (
    <BottomSheet
      open={open}
      label={t("more")}
      closeLabel={t("sheetClose")}
      onClose={onClose}
    >
      <div data-testid="more-sheet">
        <button type="button" onClick={() => run(openLoad)} className={ROW}>
          {t("load")}
        </button>
        <button type="button" onClick={() => run(save)} className={ROW}>
          {t("save")}
        </button>
        {mode !== "designer" && !signedIn && (
          <p className="pb-2 text-xs text-slate-500">{tAuth("auth.hint")}</p>
        )}
        {savedId && (
          <button type="button" onClick={() => run(saveAs)} className={ROW}>
            {t("saveAs")}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setHelpOpen(true)
            onClose()
          }}
          className={ROW}
        >
          {t("help")}
        </button>
        <button
          type="button"
          aria-expanded={noticeOpen}
          onClick={() => setNoticeOpen(!noticeOpen)}
          className={ROW}
        >
          {t("notice")}
        </button>
        {noticeOpen && <WorkNotice mode={mode} />}
      </div>
    </BottomSheet>
  )
}
