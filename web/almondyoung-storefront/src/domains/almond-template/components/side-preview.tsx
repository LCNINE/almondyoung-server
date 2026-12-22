"use client"

import { useEffect, useState } from "react"
import type { Design } from "../lib/document"
import {
  readSideDesign,
  SIDE_DRAWN,
  SIDE_FAILED,
  SIDE_READY,
} from "../lib/side-preview"
import { DesignSvg } from "./design-thumbnail"

// 어드민 템플릿 목록의 미리보기 창이 iframe 으로 연다. 시안은 어드민이 보내 주므로 쇼핑몰 로그인이 없어도 그려진다
export function SidePreview({ adminOrigin }: { adminOrigin: string }) {
  const [design, setDesign] = useState<Design | null>(null)

  useEffect(() => {
    if (!adminOrigin || window.parent === window) return

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return

      const next = readSideDesign(event, adminOrigin)
      if (next === null) return

      if (next === "invalid") {
        window.parent.postMessage({ type: SIDE_FAILED }, adminOrigin)
        return
      }

      setDesign(next)
    }

    window.addEventListener("message", onMessage)
    window.parent.postMessage({ type: SIDE_READY }, adminOrigin)

    return () => window.removeEventListener("message", onMessage)
  }, [adminOrigin])

  useEffect(() => {
    if (design) window.parent.postMessage({ type: SIDE_DRAWN }, adminOrigin)
  }, [design, adminOrigin])

  // 루트 레이아웃의 하단 메뉴·푸터·떠 있는 버튼을 덮는다
  return (
    <div className="fixed inset-0 z-[9999] bg-[#f0f1f3]">
      {design && <DesignSvg design={design} side="back" />}
    </div>
  )
}
