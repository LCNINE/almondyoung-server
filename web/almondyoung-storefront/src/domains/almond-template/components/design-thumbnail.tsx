"use client"

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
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
export function loadDesign(id: string): Promise<Design> {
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
  onLoad,
}: {
  id: string
  className?: string
  onError?: () => void
  onLoad?: () => void
}) {
  const [design, setDesign] = useState<Design | null>(null)
  const [version, setVersion] = useState(0)
  const scope = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const svgRef = useRef<SVGSVGElement>(null)
  useEffect(() => {
    let cancelled = false
    loadDesign(id)
      .then((value) => {
        if (cancelled) return

        setDesign(value)
        setVersion((current) => current + 1)
        onLoad?.()
      })
      .catch(() => !cancelled && onError?.())
    return () => {
      cancelled = true
    }
    // onError 는 매 렌더 새로 만들어져도 다시 불러오지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  // 같은 시안이 여러 번 그려져도 SVG id 가 겹치지 않게 이 사본의 id 에만 접두사를 붙인다
  useLayoutEffect(() => {
    if (svgRef.current) scopeSvgIds(svgRef.current, scope)
  }, [design, scope])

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
            key={version}
            ref={svgRef}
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

const REFERENCE_ATTRIBUTES = [
  "clip-path",
  "mask",
  "filter",
  "fill",
  "stroke",
  "href",
  "xlink:href",
  "style",
]

function scopeSvgIds(svg: SVGSVGElement, scope: string) {
  const owned = Array.from(svg.querySelectorAll("[id]")).filter(
    (element) => !element.id.startsWith(`${scope}-`)
  )
  const ids = new Set(owned.map((element) => element.id))

  if (!ids.size) return

  const rename = (value: string) =>
    value
      .replace(
        /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g,
        (match, quote: string, id: string) =>
          ids.has(id) ? `url(${quote}#${scope}-${id}${quote})` : match
      )
      .replace(/^#(.+)$/, (match, id: string) =>
        ids.has(id) ? `#${scope}-${id}` : match
      )

  for (const element of [svg, ...Array.from(svg.querySelectorAll("*"))]) {
    for (const name of REFERENCE_ATTRIBUTES) {
      const value = element.getAttribute(name)

      if (!value || !value.includes("#")) continue

      const next = rename(value)

      if (next !== value) element.setAttribute(name, next)
    }
  }

  for (const element of owned) element.id = `${scope}-${element.id}`
}
