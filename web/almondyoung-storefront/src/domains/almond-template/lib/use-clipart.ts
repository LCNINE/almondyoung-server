"use client"

import { useEffect, useSyncExternalStore } from "react"
import { clipartData, loadClipart, subscribeClipart } from "./clipart-store"

// graphic.tsx 는 서버(문서 검증)에서도 import 하므로 훅은 여기 둔다(use-uploaded-font 와 같은 이유)
export function useClipart(needed: boolean) {
  const data = useSyncExternalStore(subscribeClipart, clipartData, clipartData)

  useEffect(() => {
    // 화면 미리보기는 못 받아도 나머지 그림을 보여 준다. 인쇄는 ensureClipartFor 가 실패시킨다
    if (needed) loadClipart().catch(() => {})
  }, [needed])

  return data
}
