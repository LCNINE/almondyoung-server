import type { EditorTool } from "../../../hooks/use-almond-editor"

export function mobileLayout({
  panelOpen,
  tool,
  hasSelection,
}: {
  panelOpen: boolean
  tool: EditorTool
  hasSelection: boolean
}): { sheet: boolean; bar: "tools" | "selection" } {
  if (!hasSelection) return { sheet: panelOpen, bar: "tools" }
  if (tool !== "layers") return { sheet: false, bar: "selection" }

  return { sheet: panelOpen, bar: "selection" }
}
