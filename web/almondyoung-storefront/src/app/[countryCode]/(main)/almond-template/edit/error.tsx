"use client"

import LocalizedClientLink from "@/components/shared/localized-client-link"
import { useTranslations } from "next-intl"
import { useRouter } from "next/navigation"
import { startTransition } from "react"

export default function EditError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const t = useTranslations("almondEditor.pageError")
  const router = useRouter()

  // 로그인 만료는 루트 에러 경계가 토큰을 복구하도록 그대로 넘긴다
  if (error.digest === "UNAUTHORIZED" || error.message === "UNAUTHORIZED") {
    throw error
  }

  const retry = () => {
    startTransition(() => {
      router.refresh()
      reset()
    })
  }

  return (
    <div className="mx-auto flex min-h-[50vh] max-w-sm flex-col items-center justify-center gap-6 px-4 text-center">
      <div className="flex flex-col gap-2">
        <h1 className="text-lg font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("body")}</p>
      </div>
      <div className="flex w-full flex-col gap-2">
        <button
          type="button"
          onClick={retry}
          className="h-12 rounded-lg bg-[#20232A] px-4 text-base font-semibold text-white"
        >
          {t("retry")}
        </button>
        <LocalizedClientLink
          href="/almond-template"
          className="flex h-12 items-center justify-center rounded-lg border border-border px-4 text-base font-semibold text-foreground"
        >
          {t("gallery")}
        </LocalizedClientLink>
      </div>
    </div>
  )
}
