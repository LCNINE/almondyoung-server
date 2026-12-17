"use client"

import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import type { TeaserSummary } from "@/lib/beautytop/teaser-types"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"
import { FlowHeader, HeaderLink } from "../parts/flow-header"
import { FlowRow } from "../parts/flow-row"
import { Footnote } from "../parts/footnote"
import styles from "../parts/flow.module.css"
import { useEffect } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import { loginHref } from "../login-href"
import { fetchTeaser, TeaserError } from "../teaser-client"
import { LoadingStep } from "./loading-step"
import { WaitStep } from "./wait-step"

type MaskedResultProps = {
  shopId: number
  name: string | null
  onLocked?: () => void
}

function districtScope(summary: TeaserSummary | undefined) {
  return summary?.scopes.find((s) => {
    const keys = Object.keys(s.filters).sort().join(",")

    return keys === "category,gugun,sido"
  })
}

export function MaskedResult({ shopId, name, onLocked }: MaskedResultProps) {
  const t = useTranslations("beautytopFlow")
  const summary = useQuery({
    queryKey: ["beautytop-flow-teaser", shopId],
    queryFn: ({ signal }) =>
      fetchTeaser<TeaserSummary>({ id: String(shopId) }, signal),
    retry: false,
    staleTime: 60 * 60 * 1000,
  })
  const countryCode = useCountryCode()
  const loggedOut =
    summary.error instanceof TeaserError && summary.error.status === 401

  useEffect(() => {
    if (!loggedOut) return

    const here =
      window.location.pathname.replace(new RegExp(`^/${countryCode}`), "") +
      window.location.search
    window.location.assign(loginHref(countryCode, here))
  }, [loggedOut, countryCode])

  const scope = districtScope(summary.data)
  const lockHref = onLocked ? undefined : `/beautytop/${shopId}/lock`
  const cardClass = cn(
    styles.rise,
    styles.press,
    "flex w-full flex-col gap-[6px] rounded-[24px] bg-[#f2f4f6] px-6 py-7 text-left"
  )
  const card = (
    <>
      {name && <span className="text-[17px] font-bold">{name}</span>}
      {scope && (
        <span className="text-[17px] text-[#4e5968]">
          {t("masked.scope", {
            gugun: scope.filters.gugun ?? "",
            category: scope.filters.category ?? "",
            total: scope.total,
          })}
        </span>
      )}
      <span className="text-[60px] leading-[68px] font-extrabold text-[#c5ccd3]">
        {t.rich("masked.rank", {
          mark: (chunks) => (
            <span aria-label={t("common.maskedRank")}>{chunks}</span>
          ),
        })}
      </span>
      {onLocked && (
        <span className="pt-[6px] text-[16px] leading-6">
          {t("masked.memberHint")}
        </span>
      )}
    </>
  )
  const rows = [
    t("masked.rowRank"),
    scope?.filters.gugun
      ? t("masked.rowTop", { gugun: scope.filters.gugun })
      : t("masked.rowTopNoArea"),
    t("masked.rowPrice"),
    t("masked.rowArea"),
  ]

  if (summary.isPending || loggedOut) return <LoadingStep name={name} />
  if (summary.isError)
    return (
      <WaitStep
        seconds={5}
        onRetry={() => summary.refetch()}
        back={{ href: "/beautytop", label: t("common.toStart") }}
      />
    )

  return (
    <>
      <FlowHeader
        brand
        right={
          <HeaderLink href="/beautytop">{t("common.changeShop")}</HeaderLink>
        }
      />
      <div className="px-5 pt-2">
        {lockHref ? (
          <LocalizedClientLink href={lockHref} className={cardClass}>
            {card}
          </LocalizedClientLink>
        ) : (
          <button type="button" onClick={onLocked} className={cardClass}>
            {card}
          </button>
        )}
      </div>
      <div className="flex flex-col pt-3">
        {rows.map((title, i) => (
          <FlowRow
            key={i}
            title={title}
            href={lockHref}
            onClick={onLocked}
            locked
            delay={150 + i * 90}
          />
        ))}
      </div>
      <Footnote>{t("masked.footnote")}</Footnote>
    </>
  )
}
