import { useMediaQuery } from "@/hooks/use-media-query"
import type { EditorMode } from "./use-template-storage"

// 가로로 눕힌 폰은 폭이 768 을 넘어도 높이가 낮아 폰 배치로 본다
export const COMPACT_QUERY =
  "(max-width: 767.98px), (pointer: coarse) and (max-height: 500px)"

export function isCompactLayout(narrow: boolean, mode: EditorMode): boolean {
  return narrow && mode === "customer"
}

export function useCompactLayout(mode: EditorMode): boolean {
  const narrow = useMediaQuery(COMPACT_QUERY)

  return isCompactLayout(narrow, mode)
}
