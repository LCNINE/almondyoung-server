import { useMediaQuery } from "@/hooks/use-media-query"
import type { EditorMode } from "./use-template-storage"

export const COMPACT_QUERY = "(max-width: 767.98px)"

export function isCompactLayout(narrow: boolean, mode: EditorMode): boolean {
  return narrow && mode === "customer"
}

export function useCompactLayout(mode: EditorMode): boolean {
  const narrow = useMediaQuery(COMPACT_QUERY)

  return isCompactLayout(narrow, mode)
}
