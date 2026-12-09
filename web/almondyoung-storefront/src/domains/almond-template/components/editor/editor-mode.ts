import { createContext, useContext } from "react"
import type { EditorMode } from "../../hooks/use-template-storage"

export const EditorModeContext = createContext<EditorMode>("customer")

export function useEditorMode() {
  return useContext(EditorModeContext)
}
