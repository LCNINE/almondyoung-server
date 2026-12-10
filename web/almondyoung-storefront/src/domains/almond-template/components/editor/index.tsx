"use client"

import { useEffect } from "react"
import { useTranslations } from "next-intl"
import { listAlmondFonts } from "@/lib/api/ugc/almond-fonts"
import {
  useAlmondEditor,
  type AlmondEditorProps,
} from "../../hooks/use-almond-editor"
import { Info, X } from "lucide-react"
import { ConfirmDialog } from "../confirm-dialog"
import { Canvas } from "./canvas"
import { EditorModeContext } from "./editor-mode"
import { AuthDialog } from "./dialogs/auth-dialog"
import { HelpDialog } from "./dialogs/help-dialog"
import { IssuesDialog } from "./dialogs/issues-dialog"
import { LoadDialog } from "./dialogs/load-dialog"
import { PreviewDialog } from "./dialogs/preview-dialog"
import { ResumeDialog } from "./dialogs/resume-dialog"
import { SaveDialog } from "./dialogs/save-dialog"
import { TextDialog } from "./dialogs/text-dialog"
import { EditorHeader } from "./editor-header"
import { LoadFailed } from "./load-failed"
import { MobileEditor } from "./mobile/mobile-editor"
import { StatusBar } from "./status-bar"
import { ToolNav } from "./tool-nav"
import { ToolPanel } from "./tool-panel"
import { FONT_STYLESHEET, setUploadedFonts } from "../../lib/fonts"
import { ImagePreviews } from "../../lib/image-previews"

export function AlmondTemplateEditor(props: AlmondEditorProps) {
  const editor = useAlmondEditor(props)
  const t = useTranslations("almondEditor")
  useEffect(() => {
    listAlmondFonts()
      .then(setUploadedFonts)
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    const root = document.documentElement
    const before = root.style.cssText
    root.style.overflow = "hidden"
    root.style.overscrollBehavior = "none"

    return () => {
      root.style.cssText = before
    }
  }, [])
  const {
    message,
    toastId,
    toastRetry,
    dismissMessage,
    saveDialog,
    loadDialog,
    setHelpOpen,
    helpOpen,
    textDialog,
    issues,
    edgeWarnings,
    fontWarning,
    preview,
    design,
    resumeOffer,
  } = editor

  return (
    <EditorModeContext.Provider value={editor.mode}>
      <ImagePreviews.Provider value={design.imagePreviews ?? {}}>
        <div
          data-no-drag-scroll
          className={`fixed inset-0 z-[10000] flex ${editor.compact ? "h-dvh" : "h-screen"} flex-col overflow-hidden bg-[#f5f5f4] text-slate-900`}
        >
          <link rel="stylesheet" href={FONT_STYLESHEET} precedence="default" />
          {editor.compact ? (
            <MobileEditor editor={editor} />
          ) : (
            <>
              <EditorHeader editor={editor} />
              <div className="relative flex min-h-0 flex-1">
                <ToolNav editor={editor} />
                <ToolPanel editor={editor} />
                <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                  <Canvas editor={editor} />
                  <StatusBar editor={editor} />
                </main>
                <LoadFailed editor={editor} />
              </div>
            </>
          )}
          {message && (
            <div
              key={toastId}
              role="status"
              className="animate-in fade-in slide-in-from-top-2 absolute top-20 left-1/2 z-50 flex max-w-[90vw] -translate-x-1/2 items-center gap-2.5 rounded-xl border border-[#dcdee3] bg-white py-3 pr-3 pl-4 text-[15px] font-semibold text-[#1a1c20] shadow-[0_12px_32px_rgba(0,0,0,0.16)] duration-200"
            >
              <Info
                className="h-5 w-5 shrink-0 text-[#555d6d]"
                strokeWidth={2.4}
              />
              <span>{message}</span>
              {toastRetry && (
                <button
                  type="button"
                  onClick={() => {
                    dismissMessage()
                    toastRetry()
                  }}
                  className="shrink-0 rounded-lg bg-[#20232A] px-3 py-1.5 text-[14px] font-semibold text-white"
                >
                  {t("toast.retry")}
                </button>
              )}
              <button
                type="button"
                aria-label={t("toast.close")}
                onClick={dismissMessage}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#555d6d] hover:bg-[#f3f4f5]"
              >
                <X className="h-4 w-4" strokeWidth={2.4} />
              </button>
            </div>
          )}
          <ConfirmDialog state={editor.confirmState} />
          {saveDialog && <SaveDialog editor={editor} />}
          <AuthDialog editor={editor} />
          {loadDialog && <LoadDialog editor={editor} />}
          {!editor.compact && (
            <button
              aria-label="편집 도움말"
              onClick={() => setHelpOpen(!helpOpen)}
              className="absolute right-3 bottom-16 z-20 flex h-10 w-10 items-center justify-center rounded bg-[#303030] text-xl font-bold text-white shadow"
            >
              ?
            </button>
          )}
          {helpOpen && <HelpDialog editor={editor} />}
          {textDialog !== null && (
            <TextDialog editor={editor} textDialog={textDialog} />
          )}
          {(issues.length > 0 || edgeWarnings.length > 0 || fontWarning) && (
            <IssuesDialog editor={editor} />
          )}
          {preview && <PreviewDialog editor={editor} />}
          {resumeOffer && <ResumeDialog editor={editor} />}
        </div>
      </ImagePreviews.Provider>
    </EditorModeContext.Provider>
  )
}
