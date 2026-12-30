"use client"

import Image from "next/image"
import {
  ArrowLeft,
  Box,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  MessageSquare,
  Phone,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import {
  canAutoLoad3d,
  type DeviceHints,
} from "@/domains/products/product-details/components/model3d-viewer"
import type { InteriorTour } from "@/domains/interior/tours"
import { InteriorQuoteBar } from "./interior-quote-bar"
import { cn } from "@/lib/utils"

type Phase = "waiting" | "loading" | "ready"

const SLOW_NOTICE_MS = 8000
const POSTER_WAIT_MS = 1500

export function InteriorTourViewer({ tour }: { tour: InteriorTour }) {
  const t = useTranslations("interior.viewer")
  const [phase, setPhase] = useState<Phase>("waiting")
  const hasSite = Boolean(tour.siteUrl)
  const [photoIndex, setPhotoIndex] = useState(0)
  const [slow, setSlow] = useState(false)
  const [posterShown, setPosterShown] = useState(false)
  const [askToStart, setAskToStart] = useState(false)
  const contact = tour.contact
  const phoneDigits = contact?.phone.replace(/\D/g, "") ?? ""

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

  // 사진이 화면에 그려진 다음 프레임에 사이트를 붙여야 누른 직후 화면이 멈추지 않는다
  useEffect(() => {
    if (!hasSite || askToStart || phase !== "waiting") return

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
  }, [hasSite, askToStart, phase, posterShown])

  useEffect(() => {
    if (phase !== "loading") return

    setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), SLOW_NOTICE_MS)

    return () => window.clearTimeout(timer)
  }, [phase])

  const copyPhone = () => {
    if (!contact) return

    navigator.clipboard
      .writeText(contact.phone)
      .then(() => toast.success(t("copied")))
      .catch(() => undefined)
  }

  const movePhoto = (step: number) => {
    const total = tour.photoUrls.length

    setPhotoIndex((current) => (current + step + total) % total)
  }

  const photoSrc = hasSite ? tour.photoUrls[0] : tour.photoUrls[photoIndex]
  const photoCount = tour.photoUrls.length
  const callLabel = contact?.name
    ? t("callNamed", { name: contact.name })
    : t("call")

  return (
    <div className="fixed inset-0 flex flex-col bg-black text-white">
      {/* 3D 투어가 제 버튼을 아래쪽에 두므로 견적 막대는 덮지 않고 그 밑에 붙인다 */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {photoSrc && (
          <Image
            key={photoSrc}
            src={photoSrc}
            alt={tour.name}
            fill
            priority
            sizes="100vw"
            onLoad={() => setPosterShown(true)}
            onError={() => setPosterShown(true)}
            className={cn(
              "transition-opacity duration-300 motion-reduce:transition-none",
              hasSite ? "object-cover" : "object-contain",
              hasSite && phase === "ready" && "opacity-0"
            )}
          />
        )}

        {hasSite && phase !== "waiting" && (
          <iframe
            src={tour.siteUrl}
            title={tour.name}
            sandbox="allow-scripts allow-same-origin"
            allow="fullscreen"
            onLoad={() => setPhase("ready")}
            className={cn(
              "absolute inset-0 h-full w-full border-0 transition-opacity duration-300 motion-reduce:transition-none",
              phase === "ready"
                ? "opacity-100"
                : "pointer-events-none opacity-0"
            )}
          />
        )}

        {hasSite && phase !== "ready" && (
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
            ) : (
              <>
                <Loader2
                  aria-hidden
                  className="h-8 w-8 animate-spin motion-reduce:animate-none"
                />
                <p role="status" className="text-[14px] break-keep">
                  {slow ? t("slow") : t("loading")}
                </p>
              </>
            )}
          </div>
        )}

        {hasSite && (
          <div className="absolute top-[calc(max(22px,env(safe-area-inset-top))+56px)] left-6 flex flex-col gap-2">
            <LocalizedClientLink
              href="/interior"
              aria-label={t("back")}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white"
            >
              <ArrowLeft aria-hidden className="h-5 w-5" />
            </LocalizedClientLink>

            {contact && !tour.acceptsQuotes && (
              <a
                href={`tel:${phoneDigits}`}
                aria-label={callLabel}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white"
              >
                <Phone aria-hidden className="h-[18px] w-[18px]" />
              </a>
            )}
          </div>
        )}

        {!hasSite && (
          <div className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top)+72px)] flex items-center justify-center gap-2 px-3 md:top-20 md:px-5">
            <LocalizedClientLink
              href="/interior"
              className="pointer-events-auto flex h-11 max-w-full min-w-0 items-center gap-2 rounded-full bg-black/70 pr-4 pl-3 text-[14px] font-bold"
            >
              <ArrowLeft aria-hidden className="h-5 w-5 shrink-0" />
              <span className="sr-only">{t("back")}</span>
              <span className="truncate">{tour.name}</span>
              <span className="hidden shrink-0 text-[12px] font-normal text-white/70 sm:inline">
                · {tour.categoryName}
              </span>
            </LocalizedClientLink>
          </div>
        )}

        {!hasSite && photoCount > 0 && (
          <>
            {photoCount > 1 && (
              <>
                <button
                  type="button"
                  aria-label={t("prev")}
                  onClick={() => movePhoto(-1)}
                  className="absolute top-1/2 left-3 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 md:left-5"
                >
                  <ChevronLeft aria-hidden className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  aria-label={t("next")}
                  onClick={() => movePhoto(1)}
                  className="absolute top-1/2 right-3 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 md:right-5"
                >
                  <ChevronRight aria-hidden className="h-5 w-5" />
                </button>
              </>
            )}
            <p
              role="status"
              className={cn(
                "absolute left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-[13px] md:bottom-6",
                contact && !tour.acceptsQuotes
                  ? "bottom-[calc(env(safe-area-inset-bottom)+104px)]"
                  : "bottom-6"
              )}
            >
              {t("position", { current: photoIndex + 1, total: photoCount })}
            </p>
          </>
        )}

        {!hasSite && contact && !tour.acceptsQuotes && (
          <>
            <div className="absolute inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+24px)] flex flex-col items-center gap-2.5 md:hidden">
              <a
                href={`tel:${phoneDigits}`}
                className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[14px] bg-white px-4 text-black"
              >
                <Phone aria-hidden className="h-5 w-5 shrink-0" />
                <span className="text-[15px] font-bold">{callLabel}</span>
                <span className="text-[12px] text-zinc-600">
                  {contact.phone}
                </span>
              </a>
              <p className="text-[11px] text-zinc-400">{t("callHint")}</p>
            </div>

            <div className="absolute right-8 bottom-8 hidden w-80 rounded-[14px] bg-white p-4 text-black md:block">
              <p className="text-[12px] text-zinc-500">{t("contactTitle")}</p>
              {contact.name && (
                <p className="mt-1 text-[15px] font-bold">{contact.name}</p>
              )}
              <p className="mt-1.5 text-[20px] font-semibold">
                {contact.phone}
              </p>
              <div className="mt-3.5 flex gap-2">
                <button
                  type="button"
                  onClick={copyPhone}
                  className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-black text-[14px] font-semibold text-white"
                >
                  <Copy aria-hidden className="h-4 w-4" />
                  {t("copyNumber")}
                </button>
                <a
                  href={`sms:${phoneDigits}`}
                  className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-zinc-300 bg-white text-[14px] font-semibold text-black"
                >
                  <MessageSquare aria-hidden className="h-4 w-4" />
                  {t("sendText")}
                </a>
              </div>
            </div>
          </>
        )}
      </div>

      {contact && tour.acceptsQuotes && (
        <InteriorQuoteBar tourId={tour.id} contact={contact} />
      )}
    </div>
  )
}
