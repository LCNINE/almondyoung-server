"use client"

import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"

const AUTO_RETRIES = 3
const AUTO_GAP_SECONDS = 15

type WaitStepProps = {
  seconds: number
  onRetry: () => void
  back: { href: string; label: string }
  autoRetries?: number
}

export function WaitStep({
  seconds,
  onRetry,
  back,
  autoRetries = AUTO_RETRIES,
}: WaitStepProps) {
  const t = useTranslations("beautytopFlow.wait")
  const [left, setLeft] = useState(seconds)
  const [tries, setTries] = useState(0)
  const retryRef = useRef(onRetry)
  retryRef.current = onRetry
  const auto = tries < autoRetries

  useEffect(() => {
    setLeft(tries === 0 ? seconds : Math.max(seconds, AUTO_GAP_SECONDS))
    const timer = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000)

    return () => clearInterval(timer)
  }, [seconds, tries])

  useEffect(() => {
    if (left > 0 || !auto) return

    setTries((n) => n + 1)
    retryRef.current()
  }, [left, auto])

  return (
    <>
      <FlowHeader back={back} />
      <FlowTitle
        title={t.rich("title", { br: () => <br /> })}
        sub={auto ? t("subAuto") : t("sub")}
      />
      <BottomBar>
        <div className="flex w-full flex-col gap-3">
          <p
            aria-live="polite"
            className="m-0 text-center text-[14px] text-[#4e5968]"
          >
            {left <= 0
              ? " "
              : auto
                ? t("countdownAuto", { seconds: left })
                : t("countdown", { seconds: left })}
          </p>
          <BottomButton onClick={onRetry} disabled={left > 0}>
            {t("retry")}
          </BottomButton>
        </div>
      </BottomBar>
    </>
  )
}
