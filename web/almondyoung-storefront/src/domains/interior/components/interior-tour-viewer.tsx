"use client"

import Image from "next/image"
import { ArrowLeft, Box, Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import {
  canAutoLoad3d,
  type DeviceHints,
} from "@/domains/products/product-details/components/model3d-viewer"
import type { InteriorTour } from "@/domains/interior/tours"
import { cn } from "@/lib/utils"

type Phase = "waiting" | "loading" | "ready"
type View = "tour" | "photo"

const SLOW_NOTICE_MS = 8000
const POSTER_WAIT_MS = 1500

export function InteriorTourViewer({
  tour,
  typeLabel,
}: {
  tour: InteriorTour
  typeLabel: string
}) {
  const t = useTranslations("interior.viewer")
  const [phase, setPhase] = useState<Phase>("waiting")
  const [view, setView] = useState<View>("tour")
  const [slow, setSlow] = useState(false)
  const [posterShown, setPosterShown] = useState(false)
  const [askToStart, setAskToStart] = useState(false)
  const [progress, setProgress] = useState(0)
  const [failed, setFailed] = useState(false)
  const modelBox = useRef<HTMLDivElement>(null)
  const active = view === "tour" && phase !== "waiting"

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"

    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  useEffect(() => {
    setAskToStart(!canAutoLoad3d(navigator as Navigator & DeviceHints))
  }, [])

  // 사진이 화면에 그려진 다음 프레임에 3D 를 붙여야 누른 직후 화면이 멈추지 않는다
  useEffect(() => {
    if (askToStart || phase !== "waiting" || view !== "tour") return

    let second = 0
    const start = () => {
      second = requestAnimationFrame(() => setPhase("loading"))
    }
    const first = posterShown ? requestAnimationFrame(start) : 0
    const fallback = window.setTimeout(start, POSTER_WAIT_MS)

    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
      window.clearTimeout(fallback)
    }
  }, [askToStart, phase, view, posterShown])

  useEffect(() => {
    if (phase !== "loading") return

    setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), SLOW_NOTICE_MS)

    return () => window.clearTimeout(timer)
  }, [phase])

  // 3D 코드와 GLB 는 3D 를 보기 시작할 때만 받고, 사진으로 넘기면 GPU 메모리째 내려놓는다
  useEffect(() => {
    if (!active || !tour.modelUrl) return

    const src = tour.modelUrl
    let dispose: (() => void) | undefined
    let cancelled = false
    // 준비된 뒤 GPU 를 빼앗겨도 사진과 안내가 다시 보이게 로딩 단계로 돌린다
    const fail = () => {
      if (cancelled) return

      setFailed(true)
      setPhase("loading")
    }

    setFailed(false)
    setProgress(0)
    import("./mount-interior-viewer")
      .then(({ mountInteriorViewer }) => {
        if (cancelled || !modelBox.current) return

        dispose = mountInteriorViewer(modelBox.current, {
          src,
          onProgress: (ratio) => {
            if (!cancelled) setProgress(ratio)
          },
          onReady: () => {
            if (!cancelled) setPhase("ready")
          },
          onError: fail,
        })
      })
      .catch(fail)

    return () => {
      cancelled = true
      dispose?.()
    }
  }, [active, tour.modelUrl])

  // 사진을 보는 동안은 3D 를 내려서 배터리와 데이터를 아낀다
  const selectView = (next: View) => {
    setView(next)

    if (next === "photo") setPhase("waiting")
  }

  const showTour = view === "tour"

  return (
    <div className="fixed inset-0 bg-black text-white">
      <Image
        src={tour.imageUrl}
        alt={tour.name}
        fill
        priority
        sizes="100vw"
        onLoad={() => setPosterShown(true)}
        onError={() => setPosterShown(true)}
        className={cn(
          "transition-opacity duration-300 motion-reduce:transition-none",
          showTour ? "object-cover" : "object-contain",
          showTour && phase === "ready" && "opacity-0"
        )}
      />

      {active && tour.modelUrl && (
        <div
          ref={modelBox}
          className={cn(
            "absolute inset-0 transition-opacity duration-300 motion-reduce:transition-none",
            phase === "ready" ? "opacity-100" : "pointer-events-none opacity-0"
          )}
        />
      )}

      {/* ponytail: GLB 가 아직 없는 곳만 제작 사이트를 띄운다. 9곳 모두 modelUrl 이 차면 iframe 을 지운다 */}
      {active && !tour.modelUrl && (
        <iframe
          src={tour.tourUrl}
          title={t("frameTitle", { name: tour.name })}
          sandbox="allow-scripts allow-same-origin allow-pointer-lock"
          allow="fullscreen; xr-spatial-tracking; gyroscope; accelerometer"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setPhase("ready")}
          className={cn(
            "absolute inset-0 h-full w-full border-0 transition-opacity duration-300 motion-reduce:transition-none",
            phase === "ready" ? "opacity-100" : "pointer-events-none opacity-0"
          )}
        />
      )}

      {showTour && phase !== "ready" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/35 px-6 text-center">
          {askToStart && phase === "waiting" ? (
            <>
              <p className="text-[14px] leading-relaxed break-keep">
                {t("lightNotice")}
              </p>
              <button
                type="button"
                onClick={() => setPhase("loading")}
                className="bg-primary flex h-12 items-center gap-2 rounded-full px-6 text-[15px] font-bold text-white"
              >
                <Box aria-hidden className="h-5 w-5" />
                {t("start")}
              </button>
            </>
          ) : failed ? (
            <p role="alert" className="text-[14px] break-keep">
              {t("failed")}
            </p>
          ) : (
            <>
              <Loader2
                aria-hidden
                className="h-8 w-8 animate-spin motion-reduce:animate-none"
              />
              <p role="status" className="text-[14px] break-keep">
                {slow ? t("slow") : t("loading")}
                {progress > 0 && ` ${Math.round(progress * 100)}%`}
              </p>
            </>
          )}
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+72px)] flex items-center justify-between gap-2 px-3 md:top-20 md:px-5">
        <LocalizedClientLink
          href="/interior"
          className="pointer-events-auto flex h-11 min-w-0 items-center gap-2 rounded-full bg-black/70 pr-4 pl-3 text-[14px] font-bold"
        >
          <ArrowLeft aria-hidden className="h-5 w-5 shrink-0" />
          <span className="sr-only">{t("back")}</span>
          <span className="truncate">{tour.name}</span>
          <span className="hidden shrink-0 text-[12px] font-normal text-white/70 sm:inline">
            · {typeLabel}
          </span>
        </LocalizedClientLink>

        <div
          role="group"
          aria-label={t("viewLabel")}
          className="pointer-events-auto flex shrink-0 rounded-full bg-black/70 p-1"
        >
          {(["tour", "photo"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={view === item}
              onClick={() => selectView(item)}
              className={cn(
                "h-9 rounded-full px-4 text-[13px]",
                view === item ? "bg-white font-bold text-black" : "text-white"
              )}
            >
              {t(`tabs.${item}`)}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
