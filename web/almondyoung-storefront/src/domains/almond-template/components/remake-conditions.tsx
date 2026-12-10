"use client"

import { useTranslations } from "next-intl"

const LINES = [
  "lowRes",
  "colorDiff",
  "preview",
  "noRefund",
  "noCancel",
  "defect",
  "fileIssue",
  "refund",
] as const

// 도움말과 결제 동의가 같은 조건 문구를 쓴다
export function RemakeConditions() {
  const t = useTranslations("almondEditor.remakeConditions")

  return (
    <>
      {LINES.map((key) => (
        <p key={key}>{t(key)}</p>
      ))}
    </>
  )
}
