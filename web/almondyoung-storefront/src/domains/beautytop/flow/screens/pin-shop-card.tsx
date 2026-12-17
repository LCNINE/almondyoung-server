"use client"

import { ExternalLink, X } from "lucide-react"
import { useTranslations } from "next-intl"
import type { BeautyTopShop } from "../../types"
import { placeLink } from "../model/area"
import { sharedService, type ServiceOption } from "../model/price"
import { ourReviews, useFlowShop } from "../use-flow-data"

const won = (value: number) => value.toLocaleString("ko-KR")

type PinShopCardProps = {
  id: number
  ourShop: BeautyTopShop
  ourServices: ServiceOption[]
  onClose: () => void
}

export function PinShopCard({
  id,
  ourShop,
  ourServices,
  onClose,
}: PinShopCardProps) {
  const t = useTranslations("beautytopFlow.area")
  const shop = useFlowShop(id)
  const data = shop.data
  const link = data ? placeLink(data) : null
  const theirReviews = data ? ourReviews(data) : null
  const myReviews = ourReviews(ourShop)
  const service = data ? sharedService(ourServices, data.prices ?? []) : null

  return (
    <div aria-live="polite" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        {data ? (
          <div className="flex min-w-0 flex-col gap-1">
            {link ? (
              <a
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-[6px] text-[20px] leading-7 font-bold text-[#191f28]"
              >
                <span className="truncate">{data.name}</span>
                <ExternalLink
                  aria-hidden="true"
                  className="size-4 shrink-0 text-[#8b95a1]"
                />
                <span className="sr-only">
                  {link.kind === "naver" ? t("openNaver") : t("openKakao")}
                  {t("newWindow")}
                </span>
              </a>
            ) : (
              <span className="truncate text-[20px] leading-7 font-bold">
                {data.name}
              </span>
            )}
            <span className="text-[15px] text-[#4e5968]">
              {data.category}
              {link && (
                <>
                  {" · "}
                  <span className="text-[#1b64da]">
                    {link.kind === "naver" ? t("openNaver") : t("openKakao")}
                  </span>
                </>
              )}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-2 pt-1">
            <div className="h-6 w-40 rounded-lg bg-[#e5e8eb]" />
            <div className="h-4 w-28 rounded-lg bg-[#e5e8eb]" />
          </div>
        )}
        <button
          type="button"
          aria-label={t("pinClose")}
          onClick={onClose}
          className="-mt-2 -mr-3 flex size-11 shrink-0 items-center justify-center"
        >
          <X aria-hidden="true" className="size-5 text-[#8b95a1]" />
        </button>
      </div>
      {shop.isError && (
        <p className="m-0 text-[15px] text-[#4e5968]">{t("pinFailed")}</p>
      )}
      {data && (
        <div className="flex flex-col rounded-2xl bg-[#f2f4f6] px-4 py-1 text-[15px]">
          <div className="flex min-h-12 items-center justify-between gap-3">
            <span className="text-[#4e5968]">{t("pinReviews")}</span>
            <span>
              <b>
                {theirReviews === null
                  ? t("pinNone")
                  : t("count", { count: won(theirReviews) })}
              </b>
              {myReviews !== null && (
                <span className="text-[#4e5968]">
                  {" · "}
                  {t("pinOurs", {
                    value: t("count", { count: won(myReviews) }),
                  })}
                </span>
              )}
            </span>
          </div>
          {service && (
            <div className="flex min-h-12 items-center justify-between gap-3 border-t border-[#e5e8eb]">
              <span className="truncate text-[#4e5968]">{service.name}</span>
              <span className="shrink-0">
                <b>{t("won", { price: won(service.theirs) })}</b>
                <span className="text-[#4e5968]">
                  {" · "}
                  {t("pinOurs", {
                    value: t("won", { price: won(service.ours) }),
                  })}
                </span>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
