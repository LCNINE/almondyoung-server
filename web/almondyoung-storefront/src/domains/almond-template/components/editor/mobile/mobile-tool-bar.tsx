import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { chooseTool, TOOL_GROUPS } from "../tool-nav"

const TOOLS = TOOL_GROUPS.flat()

export function MobileToolBar({
  editor,
  sheetOpen,
}: {
  editor: AlmondEditor
  sheetOpen: boolean
}) {
  const t = useTranslations("almondEditor.mobile")

  return (
    <nav
      data-testid="mobile-tool-bar"
      aria-label={t("tools")}
      className="flex h-16 shrink-0 touch-pan-x overflow-x-auto overflow-y-hidden overscroll-contain border-t border-[#e0e1e5] bg-white"
    >
      {TOOLS.map(([id, ToolIcon, label]) => {
        const on = editor.tool === id && sheetOpen

        return (
          <button
            key={id}
            type="button"
            aria-label={label}
            aria-pressed={on}
            onClick={() =>
              on ? editor.setPanelOpen(false) : chooseTool(editor, id)
            }
            className="flex h-16 w-[60px] shrink-0 flex-col items-center justify-center gap-y-1"
          >
            <span
              className={`flex size-8 items-center justify-center rounded-[6px] ${on ? "bg-[#20232A]" : ""}`}
            >
              <ToolIcon
                size={22}
                strokeWidth={1.6}
                className={on ? "text-white" : "text-[#20232A]"}
              />
            </span>
            <span className="text-[12px] leading-none font-semibold whitespace-nowrap text-[#4E5255]">
              {label}
            </span>
          </button>
        )
      })}
    </nav>
  )
}
