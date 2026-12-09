import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { Canvas } from "../canvas"
import { LoadFailed } from "../load-failed"
import { StatusBar } from "../status-bar"
import { TOOL_GROUPS } from "../tool-nav"
import { ToolMenu } from "../tool-panel"
import { BottomSheet } from "./bottom-sheet"
import { MobileHeader } from "./mobile-header"
import { mobileLayout } from "./mobile-layout"
import { MobileToolBar } from "./mobile-tool-bar"

export function MobileEditor({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const { tool, panelOpen, setPanelOpen, selected, group } = editor
  const layout = mobileLayout({
    panelOpen,
    tool,
    hasSelection:
      (!!selected && selected.visible !== false) || group.length > 1,
  })
  const toolLabel = TOOL_GROUPS.flat().find(([id]) => id === tool)?.[2]

  return (
    <>
      <MobileHeader editor={editor} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <Canvas editor={editor} />
          <StatusBar editor={editor} />
        </main>
        <BottomSheet
          open={layout.sheet}
          label={toolLabel ?? t("tools")}
          closeLabel={t("sheetClose")}
          onClose={() => setPanelOpen(false)}
        >
          <ToolMenu editor={editor} hidden={false} />
        </BottomSheet>
        <MobileToolBar editor={editor} sheetOpen={layout.sheet} />
        <LoadFailed editor={editor} />
      </div>
    </>
  )
}
