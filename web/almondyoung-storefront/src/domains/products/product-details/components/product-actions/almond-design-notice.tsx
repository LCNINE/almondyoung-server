"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import {
  DesignThumbnail,
  loadDesign,
} from "@/domains/almond-template/components/design-thumbnail"

// 아몬드템플릿에서 「이 시안으로 주문하기」로 넘어왔을 때, 옵션을 고르기 전부터 시안이 붙어 있음을 보여 준다
export function AlmondDesignNotice({
  designId,
  attached,
  hint,
  pickSize,
}: {
  designId: string
  attached: boolean
  hint?: string
  pickSize?: { label: string; onPick: () => void }
}) {
  const t = useTranslations("productDetail.options")
  const [lowRes, setLowRes] = useState(false)
  useEffect(() => {
    let cancelled = false
    setLowRes(false)
    loadDesign(designId)
      .then((design) => !cancelled && setLowRes(design.lowResAccepted === true))
      .catch(() => !cancelled && setLowRes(false))

    return () => {
      cancelled = true
    }
  }, [designId])

  return (
    <div className="border-border bg-muted flex items-center gap-3 rounded-lg border p-3">
      <DesignThumbnail
        id={designId}
        className="h-14 w-20 rounded border bg-white"
      />
      <div className="min-w-0 text-sm">
        <p className="text-foreground font-semibold">
          {t("almondDesignTitle")}
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {hint ??
            (attached
              ? t("almondDesignAttached")
              : t("almondDesignChooseOption"))}
        </p>
        {pickSize && (
          <button
            type="button"
            onClick={pickSize.onPick}
            className="border-border text-foreground mt-2 min-h-11 rounded-md border bg-white px-3 text-xs font-semibold"
          >
            {pickSize.label}
          </button>
        )}
        {lowRes && (
          <p className="text-foreground mt-1 text-xs font-semibold">
            {t("almondDesignLowRes")}
          </p>
        )}
      </div>
    </div>
  )
}
