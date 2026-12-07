"use client"

import Image from "next/image"
import { Box } from "lucide-react"
import { preconnect } from "react-dom"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import type { InteriorTour } from "@/domains/interior/tours"

interface InteriorTourCardProps {
  tour: InteriorTour
  areaLabel: string | null
  ctaLabel: string
  priority: boolean
}

export function InteriorTourCard({
  tour,
  areaLabel,
  ctaLabel,
  priority,
}: InteriorTourCardProps) {
  // 누르기 직전에 3D 코드를 받아 두고 서버와 연결을 열어 두면 상세 진입이 그만큼 빨라진다
  const warmUp = () => {
    if (!tour.modelUrl) return

    import("./mount-interior-viewer").catch(() => undefined)
    preconnect(new URL(tour.modelUrl, location.href).origin)
  }

  return (
    <LocalizedClientLink
      href={`/interior/${tour.id}`}
      onPointerEnter={warmUp}
      onTouchStart={warmUp}
      onFocus={warmUp}
      className="group border-border hover:border-primary focus-visible:border-primary block overflow-hidden rounded-lg border bg-white transition-colors focus-visible:outline-none"
    >
      <div className="bg-muted relative aspect-[3/2] overflow-hidden">
        {tour.photoUrls[0] && (
          <Image
            src={tour.photoUrls[0]}
            alt={tour.name}
            fill
            priority={priority}
            sizes="(min-width: 1280px) 300px, (min-width: 768px) 33vw, 50vw"
            className="object-cover transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transition-none"
          />
        )}
        <span className="absolute top-2 left-2 rounded bg-black/70 px-2 py-0.5 text-[11px] font-bold text-white md:top-3 md:left-3 md:text-[12px]">
          {tour.categoryName}
        </span>
        {tour.modelUrl && (
          <span className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 rounded-lg bg-black/45 px-3 py-2 text-[11px] font-bold text-white md:text-[12px]">
            <Box aria-hidden className="h-5 w-5 md:h-6 md:w-6" />
            {ctaLabel}
          </span>
        )}
      </div>
      <div className="px-3 py-2.5 md:px-4 md:py-3">
        <p className="text-foreground line-clamp-1 text-[14px] font-bold md:text-[16px]">
          {tour.name}
        </p>
        <p className="text-muted-foreground mt-0.5 text-[12px] md:text-[13px]">
          {areaLabel ? `${tour.categoryName} · ${areaLabel}` : tour.categoryName}
        </p>
      </div>
    </LocalizedClientLink>
  )
}
