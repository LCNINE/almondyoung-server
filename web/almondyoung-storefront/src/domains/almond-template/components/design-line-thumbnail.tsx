"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { DesignThumbnail } from "./design-thumbnail"

const DESIGN_ID = /^[0-9a-f-]{36}$/

// 줄 메타데이터에 실린 주문용 시안 id 를 꺼낸다
export function almondDesignIdOf(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined

  const id = (metadata as Record<string, unknown>).almond_design_id

  return typeof id === "string" && DESIGN_ID.test(id) ? id : undefined
}

// 줄 썸네일 자리에 시안을 그리고 누르면 크게 보여 준다
export function DesignLineThumbnail({
  id,
  fallback,
  className,
}: {
  id: string
  fallback: React.ReactNode
  className?: string
}) {
  const t = useTranslations("almondEditor.designLine")
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)

  if (failed) return <>{fallback}</>

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={t("zoom")}
          disabled={!loaded}
          className="block shrink-0 cursor-zoom-in disabled:cursor-default"
        >
          <DesignThumbnail
            id={id}
            className={cn("rounded-md", className)}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        </button>
      </DialogTrigger>
      <DialogContent
        className="sm:max-w-2xl"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DesignThumbnail
          id={id}
          className="h-[60vh] w-full"
          onError={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  )
}
