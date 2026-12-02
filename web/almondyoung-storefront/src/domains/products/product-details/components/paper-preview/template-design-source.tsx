"use client"

import { createContext, type ReactNode, useContext, useMemo } from "react"
import { getAlmondTemplate } from "@/lib/api/ugc/almond-templates"

export type LoadDesign = (templateId: string) => Promise<unknown>

export const loadPublishedDesign: LoadDesign = async (templateId) =>
  (await getAlmondTemplate(templateId)).design

const DraftDesign = createContext<{
  templateId: string
  design: unknown
} | null>(null)

// 게시 전 시안은 공개 API 가 주지 않는다. 미리보기 화면이 관리자 권한으로 받은 시안을 3D·장면 사진에 넘긴다
export function DraftDesignProvider({
  templateId,
  design,
  children,
}: {
  templateId: string
  design: unknown
  children: ReactNode
}) {
  const value = useMemo(() => ({ templateId, design }), [templateId, design])

  return <DraftDesign.Provider value={value}>{children}</DraftDesign.Provider>
}

export function useLoadDesign(): LoadDesign {
  const draft = useContext(DraftDesign)

  return useMemo(
    () =>
      draft
        ? (templateId: string) =>
            templateId === draft.templateId
              ? Promise.resolve(draft.design)
              : loadPublishedDesign(templateId)
        : loadPublishedDesign,
    [draft]
  )
}
