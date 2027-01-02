"use client"

import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"

type WaitStepProps = {
  seconds: number
  onRetry: () => void
  back: { href: string; label: string }
}

export function WaitStep({ seconds, onRetry, back }: WaitStepProps) {
  const t = useTranslations("beautytopFlow.wait")
  const [left, setLeft] = useState(seconds)

  useEffect(() => {
    setLeft(seconds)
    const timer = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000)

    return () => clearInterval(timer)
  }, [seconds])

  return (
    <>
      <FlowHeader back={back} />
      <FlowTitle title={t.rich("title", { br: () => <br /> })} sub={t("sub")} />
      <BottomBar>
        <div className="flex w-full flex-col gap-3">
          <p
            aria-live="polite"
            className="m-0 text-center text-[14px] text-[#4e5968]"
          >
            {left > 0 ? t("countdown", { seconds: left }) : " "}
          </p>
          <BottomButton onClick={onRetry} disabled={left > 0}>
            {t("retry")}
          </BottomButton>
        </div>
      </BottomBar>
    </>
  )
}
