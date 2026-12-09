"use client"

import { useEffect, useState } from "react"
import { getAlmondDesign } from "@/lib/api/ugc/almond-designs"
import { cn } from "@/lib/utils"
import {
  parseDesign,
  sideBackground,
  unfiltered,
  type Design,
} from "../lib/document"
import { Backdrop } from "./graphic"
import { LayerStack } from "./layer-stack"
import { ImagePreviews } from "../lib/image-previews"

const designRequests = new Map<string, Promise<Design>>()

// 같은 시안은 화면에 몇 번을 그려도 한 번만 불러온다
function loadDesign(id: string): Promise<Design> {
  const cached = designRequests.get(id)
  if (cached) return cached

  const request = getAlmondDesign(id).then((value) => parseDesign(value.design))
  designRequests.set(id, request)
  request.catch(() => designRequests.delete(id))

  return request
}

// 주문용으로 저장한 시안(almond-designs)의 앞면을 편집기와 같은 그리기로 작게 보여 준다
export function DesignThumbnail({
  id,
  className,
  onError,
}: {
  id: string
  className?: string
  onError?: () => void
}) {
  const [design, setDesign] = useState<Design | null>(null)
  useEffect(() => {
    let cancelled = false
    loadDesign(id)
      .then((value) => !cancelled && setDesign(value))
      .catch(() => !cancelled && onError?.())
    return () => {
      cancelled = true
    }
    // onError 는 매 렌더 새로 만들어져도 다시 불러오지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  return (
    <span
      className={cn(
        "bg-muted flex shrink-0 items-center justify-center overflow-hidden",
        className ?? "h-14 w-20"
      )}
    >
      {design && (
        <ImagePreviews.Provider value={design.imagePreviews ?? {}}>
          <svg
            viewBox={`0 0 ${design.widthMm} ${design.heightMm}`}
            className="h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <clipPath id={`thumb-${id}`}>
                <rect width={design.widthMm} height={design.heightMm} />
              </clipPath>
            </defs>
            <g clipPath={`url(#thumb-${id})`}>
              <Backdrop value={sideBackground(design, "front")} />
              <LayerStack
                layers={design.front}
                backdrop={(filtered) => (
                  <Backdrop
                    value={
                      filtered
                        ? sideBackground(design, "front")
                        : unfiltered(sideBackground(design, "front"))
                    }
                  />
                )}
              />
            </g>
          </svg>
        </ImagePreviews.Provider>
      )}
    </span>
  )
}
