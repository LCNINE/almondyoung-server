"use client"

import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import { loginHref, searchPath } from "../login-href"
import { fetchTeaser, TeaserError } from "../teaser-client"
import type { TeaserShop } from "@/lib/beautytop/teaser-types"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { FlowHeader } from "../parts/flow-header"
import { FlowRow } from "../parts/flow-row"
import styles from "../parts/flow.module.css"
import { MissingStep } from "./missing-step"
import { WaitStep } from "./wait-step"

export function PickStep({ q }: { q: string }) {
  const t = useTranslations("beautytopFlow")
  const search = useQuery({
    queryKey: ["beautytop-flow-search", q],
    queryFn: ({ signal }) => fetchTeaser<TeaserShop[]>({ search: q }, signal),
    retry: false,
    staleTime: 60 * 60 * 1000,
  })
  const countryCode = useCountryCode()
  const back = {
    href: `/beautytop?q=${encodeURIComponent(q)}`,
    label: t("common.toStart"),
  }
  const loggedOut =
    search.error instanceof TeaserError && search.error.status === 401

  useEffect(() => {
    if (loggedOut) window.location.assign(loginHref(countryCode, searchPath(q)))
  }, [loggedOut, countryCode, q])

  if (search.isError && !loggedOut)
    return <WaitStep seconds={5} onRetry={() => search.refetch()} back={back} />
  if (search.data && search.data.length === 0) return <MissingStep q={q} />

  return (
    <>
      <FlowHeader back={back} />
      <div className="flex flex-col gap-[10px] px-6 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[15px] text-[#4e5968]">
            {t.rich("search.query", {
              q,
              b: (chunks) => <b className="text-[#191f28]">{chunks}</b>,
            })}
          </span>
          <LocalizedClientLink
            href={back.href}
            className="flex min-h-11 items-center px-1 text-[15px] font-bold text-[#1b64da]"
          >
            {t("search.edit")}
          </LocalizedClientLink>
        </div>
        <h1 className="m-0 text-[26px] leading-9 font-bold">
          {t("search.title")}
        </h1>
        <p className="m-0 text-[16px] leading-6 text-[#4e5968]">
          {t("search.sub")}
        </p>
      </div>
      <div className="flex flex-col pt-5" aria-busy={!search.data}>
        {!search.data &&
          [0, 1, 2].map((i) => (
            <div
              key={i}
              className="mx-6 flex min-h-20 flex-col justify-center gap-2"
            >
              <span
                className={`${styles.skeleton} h-5 w-40 rounded-md bg-[#f2f4f6]`}
              />
              <span
                className={`${styles.skeleton} h-4 w-28 rounded-md bg-[#f2f4f6]`}
              />
            </div>
          ))}
        {search.data?.map((shop, i) => (
          <FlowRow
            key={shop.id}
            className="mx-3 px-3"
            href={`/beautytop/${shop.id}?name=${encodeURIComponent(shop.name)}`}
            title={shop.name}
            sub={
              shop.dong
                ? t("search.place", {
                    gugun: shop.gugun,
                    dong: shop.dong,
                    category: shop.category,
                  })
                : t("search.placeNoDong", {
                    gugun: shop.gugun,
                    category: shop.category,
                  })
            }
            delay={60 + i * 90}
          />
        ))}
      </div>
      {search.data && (
        <div className="mt-auto px-3 pt-4 pb-6">
          <LocalizedClientLink
            href={`/beautytop/search?q=${encodeURIComponent(q)}&missing=1`}
            className={`${styles.row} flex min-h-14 items-center justify-between px-3 text-[16px] text-[#4e5968]`}
            style={{
              animationDelay: `${60 + (search.data?.length ?? 0) * 90}ms`,
            }}
          >
            {t("search.notHere")}
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#8b95a1"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </LocalizedClientLink>
        </div>
      )}
    </>
  )
}
