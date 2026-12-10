import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { Canvas } from "../canvas"
import { LoadFailed } from "../load-failed"
import { GuideToggles } from "../status-bar"
import { TOOL_GROUPS } from "../tool-nav"
import { ToolMenu } from "../tool-panel"
import { BottomSheet } from "./bottom-sheet"
import { MobileHeader } from "./mobile-header"
import { mobileLayout } from "./mobile-layout"
import { MobileToolBar } from "./mobile-tool-bar"
import { MoreSheet } from "./more-sheet"
import { PropertySheet } from "./property-sheet"
import { SelectionBar } from "./selection-bar"
import { StatusPill } from "./status-pill"

export function MobileEditor({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const { tool, panelOpen, setPanelOpen, selected, group } = editor
  const [moreOpen, setMoreOpen] = useState(false)

  useEffect(() => {
    if (panelOpen) setMoreOpen(false)
  }, [panelOpen])

  useEffect(() => {
    if (!editor.propSheet) return

    setMoreOpen(false)
    setPanelOpen(false)
  }, [editor.propSheet])

  const layout = mobileLayout({
    panelOpen,
    tool,
    hasSelection:
      (!!selected && selected.visible !== false) || group.length > 1,
  })
  const first = useRef(true)

  useEffect(() => {
    if (first.current) {
      first.current = false

      return
    }

    // 손가락으로 키워 둔 배율은 시트를 여닫아도 그대로 둔다
    if (editor.zoom !== 1) return

    editor.zoomReset()
  }, [layout.sheet, moreOpen])

  const toolSheet = layout.sheet && !moreOpen
  const propOpen = !!editor.propSheet

  useEffect(() => {
    if (toolSheet || moreOpen || propOpen || editor.preview)
      editor.setHelpOpen(false)
  }, [toolSheet, moreOpen, propOpen, editor.preview])

  const toolLabel = TOOL_GROUPS.flat().find(([id]) => id === tool)?.[2]

  return (
    <>
      <MobileHeader
        editor={editor}
        onMore={() => {
          setMoreOpen(true)
          setPanelOpen(false)
          editor.setPropSheet(null)
        }}
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <Canvas editor={editor} />
          {!editor.propSheet && !toolSheet && !moreOpen && (
            <StatusPill editor={editor} />
          )}
        </main>
        <BottomSheet
          open={layout.sheet && !moreOpen && !editor.propSheet}
          label={toolLabel ?? t("tools")}
          closeLabel={t("sheetClose")}
          onClose={() => setPanelOpen(false)}
        >
          <ToolMenu editor={editor} hidden={false} />
          {tool === "spec" && (
            <GuideToggles editor={editor} className="mt-3 text-sm" />
          )}
        </BottomSheet>
        <MoreSheet
          editor={editor}
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
        />
        <PropertySheet editor={editor} />
        {layout.bar === "selection" ? (
          <SelectionBar editor={editor} />
        ) : (
          <MobileToolBar
            editor={editor}
            sheetOpen={layout.sheet && !moreOpen}
          />
        )}
        <LoadFailed editor={editor} />
      </div>
    </>
  )
}
