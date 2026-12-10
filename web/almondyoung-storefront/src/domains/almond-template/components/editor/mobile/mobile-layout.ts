import type { EditorTool } from "../../../hooks/use-almond-editor"
import type { EditorMode } from "../../../hooks/use-template-storage"
import { SHAPE_TEXT_TYPES, type Layer } from "../../../lib/document"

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

export type SelectionAction =
  | "done"
  | "edit"
  | "font"
  | "size"
  | "color"
  | "copy"
  | "forward"
  | "delete"
  | "unlock"

export function editActionFor(layer: Layer): "text" | "crop" | "photo" | null {
  if (layer.type === "text" || SHAPE_TEXT_TYPES.has(layer.type)) return "text"
  if (layer.type === "image") return "crop"
  if (layer.type === "frame") return "photo"

  return null
}

export function selectionActions(
  layer: Layer | undefined,
  groupCount: number,
  mode: EditorMode,
  members: Layer[] = []
): SelectionAction[] {
  if (groupCount > 1) {
    const free = (item: Layer) =>
      mode === "designer" || (!item.locked && item.editable !== false)
    if (members.length && !members.some(free)) return ["done"]

    return ["done", "copy", "forward", "delete"]
  }
  if (!layer) return ["done"]
  if (mode === "customer" && layer.editable === false) return ["done"]

  if (layer.locked) return ["done", "unlock"]

  const actions: SelectionAction[] = ["done"]
  if (editActionFor(layer)) actions.push("edit")
  if (layer.type === "text") actions.push("font")
  actions.push("size")
  if (layer.type !== "image" && layer.type !== "frame") actions.push("color")
  actions.push("copy", "forward", "delete")

  return actions
}

export function keyboardInset(
  innerHeight: number,
  viewport: { height: number; offsetTop: number }
): number {
  return Math.max(0, innerHeight - viewport.height - viewport.offsetTop)
}
