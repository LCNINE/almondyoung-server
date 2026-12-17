"use client"

import { useTranslations } from "next-intl"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"

type ConfirmStepProps = {
  days: number | null
  busy: boolean
  onLater: () => void
  onNow: () => void
  back: { href: string; label: string }
}

export function ConfirmStep({
  days,
  busy,
  onLater,
  onNow,
  back,
}: ConfirmStepProps) {
  const t = useTranslations("beautytopFlow.confirm")

  return (
    <>
      <FlowHeader back={back} />
      <FlowTitle
        title={t.rich("title", { br: () => <br /> })}
        sub={days !== null ? t("sub", { days }) : undefined}
      />
      <BottomBar>
        <BottomButton tone="gray" onClick={onLater} disabled={busy}>
          {t("later")}
        </BottomButton>
        <BottomButton onClick={onNow} disabled={busy}>
          {t("now")}
        </BottomButton>
      </BottomBar>
    </>
  )
}
