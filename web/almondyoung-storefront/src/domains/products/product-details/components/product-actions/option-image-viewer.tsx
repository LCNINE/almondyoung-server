"use client"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import type { StockLabel } from "./option-stock"

export type OptionImageSlide = {
  value: string
  imageFileId: string
  stock: StockLabel
}

const SWIPE_MIN_PX = 40

export default function OptionImageViewer({
  open,
  onOpenChange,
  slides,
  startValue,
  onChoose,
  variant,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slides: OptionImageSlide[]
  startValue: string
  onChoose: (value: string) => void
  variant: "dialog" | "fullscreen"
}) {
  const t = useTranslations("productDetail.options")
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      slides.findIndex((s) => s.value === startValue)
    )
  )
  const touchStartX = useRef<number | null>(null)

  const slide = slides[index]
  if (!slide) return null

  const total = slides.length
  const many = total > 1
  const move = (step: number) => setIndex((i) => (i + step + total) % total)
  const soldOut = slide.stock.kind === "soldOut"
  const fullscreen = variant === "fullscreen"

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!many) return
    if (event.key === "ArrowRight") move(1)
    if (event.key === "ArrowLeft") move(-1)
  }

  const onTouchEnd = (clientX: number) => {
    const start = touchStartX.current
    touchStartX.current = null
    if (!many || start === null) return

    const dx = clientX - start
    if (Math.abs(dx) >= SWIPE_MIN_PX) move(dx < 0 ? 1 : -1)
  }

  const stockText = () => {
    if (slide.stock.kind === "low") {
      return (
        <span className="text-[13px] font-medium text-red-500">
          {t("stockLow", { count: slide.stock.n })}
        </span>
      )
    }
    if (slide.stock.kind === "count") {
      return (
        <span
          className={cn(
            "text-[13px]",
            fullscreen ? "text-white/70" : "text-gray-500"
          )}
        >
          {t("stockCount", { count: slide.stock.n })}
        </span>
      )
    }
    if (slide.stock.kind === "plenty") {
      return (
        <span
          className={cn(
            "text-[13px]",
            fullscreen ? "text-white/70" : "text-gray-500"
          )}
        >
          {t("stockPlenty")}
        </span>
      )
    }

    return null
  }

  const arrow = (step: 1 | -1) => (
    <button
      type="button"
      data-testid={step === 1 ? "viewer-next" : "viewer-prev"}
      aria-label={step === 1 ? t("viewerNext") : t("viewerPrev")}
      onClick={() => move(step)}
      className={cn(
        "absolute top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-black shadow-md",
        step === 1 ? "right-3" : "left-3"
      )}
    >
      {step === 1 ? (
        <ChevronRight className="size-5" aria-hidden="true" />
      ) : (
        <ChevronLeft className="size-5" aria-hidden="true" />
      )}
    </button>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        className={cn(
          "gap-0 overflow-hidden p-0",
          fullscreen
            ? "h-dvh max-w-none justify-center rounded-none border-0 bg-black/85 text-white sm:max-w-none [&>button]:text-white"
            : "max-w-[560px] sm:max-w-[560px]"
        )}
      >
        <DialogTitle className="sr-only">{slide.value}</DialogTitle>

        <div
          data-testid="viewer-stage"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null
          }}
          onTouchEnd={(e) => onTouchEnd(e.changedTouches[0]?.clientX ?? 0)}
          className="relative aspect-square w-full bg-gray-100"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={getThumbnailUrl(slide.imageFileId)}
            alt={slide.value}
            className="size-full object-contain"
          />
          {many && !fullscreen && (
            <span
              data-testid="viewer-counter"
              className="absolute top-3 left-3 rounded-full bg-black/60 px-2.5 py-1 text-[12px] text-white"
            >
              {t("viewerCounter", { current: index + 1, total })}
            </span>
          )}
          {many && fullscreen && (
            <span data-testid="viewer-counter" className="sr-only">
              {t("viewerCounter", { current: index + 1, total })}
            </span>
          )}
          {many && arrow(-1)}
          {many && arrow(1)}
        </div>

        {many && fullscreen && (
          <div
            data-testid="viewer-dots"
            className="flex justify-center gap-1.5 py-3"
          >
            {slides.map((s, i) => (
              <span
                key={s.value}
                className={cn(
                  "size-1.5 rounded-full",
                  i === index ? "bg-white" : "bg-white/40"
                )}
              />
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <div className="flex min-w-0 flex-col">
            <span
              data-testid="viewer-value"
              className="truncate text-[15px] font-bold"
            >
              {slide.value}
            </span>
            {stockText()}
          </div>
          <Button
            type="button"
            data-testid="viewer-choose"
            disabled={soldOut}
            onClick={() => onChoose(slide.value)}
            className="shrink-0"
          >
            {soldOut ? t("soldOut") : t("viewerChoose")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
