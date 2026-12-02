"use client"

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react"
import { useTranslations } from "next-intl"
import { formatPrice } from "@/lib/utils/price-utils"
import { TemplateAddendumSection } from "@/domains/products/product-details/components/paper-preview/template-addendum-section"
import {
  PREVIEW_READY,
  type PreviewDraft,
  readPreviewDraft,
} from "../lib/publish-preview"

const Draft = createContext<PreviewDraft | null>(null)

// 게시 화면(어드민 창)이 이 창을 열고, 준비됐다는 신호를 받으면 입력 중인 초안을 보낸다
export function PublishPreviewProvider({
  adminOrigin,
  children,
}: {
  adminOrigin: string
  children: ReactNode
}) {
  const [draft, setDraft] = useState<PreviewDraft | null>(null)

  useEffect(() => {
    if (!adminOrigin) return

    const onMessage = (event: MessageEvent) => {
      // 같은 어드민 출처라도 이 창을 연 창이 보낸 것만 받는다
      if (!event.source || event.source !== window.opener) return

      const next = readPreviewDraft(event, adminOrigin)
      if (next) setDraft(next)
    }

    window.addEventListener("message", onMessage)
    window.opener?.postMessage({ type: PREVIEW_READY }, adminOrigin)

    return () => window.removeEventListener("message", onMessage)
  }, [adminOrigin])

  return <Draft.Provider value={draft}>{children}</Draft.Provider>
}

export function PublishPreviewSummary({
  title,
  isPrimaryHeading = false,
}: {
  title: string
  isPrimaryHeading?: boolean
}) {
  const t = useTranslations("productDetail.publishPreview")
  const draft = useContext(Draft)
  const Heading = isPrimaryHeading ? "h1" : "h2"

  return (
    <div className="flex flex-col gap-4 py-4">
      <Heading className="text-foreground text-xl font-bold break-keep">
        {draft?.name || title}
      </Heading>
      {!draft && (
        <p className="text-muted-foreground text-sm">{t("waiting")}</p>
      )}
      {draft?.priceFrom != null && (
        <p className="text-foreground text-2xl font-bold">
          {t("priceFrom", { price: formatPrice(draft.priceFrom) })}
        </p>
      )}
      {draft?.shippingFee != null && (
        <p className="text-muted-foreground text-sm">
          {draft.shippingFee === 0
            ? t("freeShipping")
            : t("shippingFee", { fee: formatPrice(draft.shippingFee) })}
        </p>
      )}
      {!!draft?.options.length && (
        <div
          role="group"
          aria-label={t("optionsTitle")}
          className="flex flex-col gap-3"
        >
          {draft.options.map((option) => (
            <div key={option.group} className="flex flex-col gap-2">
              <span className="text-foreground text-sm font-semibold">
                {option.group}
              </span>
              <span className="flex flex-wrap gap-2">
                {option.values.map((value) => (
                  <span
                    key={value}
                    className="border-border text-foreground rounded-lg border px-3 py-1 text-sm"
                  >
                    {value}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function PublishPreviewDescription({ name }: { name: string }) {
  const draft = useContext(Draft)
  const markdown = draft?.description.trim()
  if (!markdown) return null

  return (
    <TemplateAddendumSection markdown={markdown} name={draft?.name || name} />
  )
}
