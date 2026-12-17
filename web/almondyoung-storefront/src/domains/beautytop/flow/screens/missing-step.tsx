import { useTranslations } from "next-intl"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import styles from "../parts/flow.module.css"

export function MissingStep({ q }: { q: string }) {
  const t = useTranslations("beautytopFlow")
  const back = `/beautytop?q=${encodeURIComponent(q)}`

  return (
    <>
      <FlowHeader back={{ href: back, label: t("common.toStart") }} />
      <FlowTitle
        title={t.rich("missing.title", { br: () => <br /> })}
        sub={t("missing.sub")}
      />
      <div
        className={`${styles.rise} mx-5 mt-7 flex flex-col gap-[10px] rounded-[20px] bg-[#f2f4f6] px-6 py-5 text-[16px] leading-6`}
        style={{ animationDelay: "150ms" }}
      >
        <span className="font-bold">{t("missing.tipsTitle")}</span>
        <span className="text-[#4e5968]">{t("missing.tip1")}</span>
        <span className="text-[#4e5968]">{t("missing.tip2")}</span>
        <span className="text-[#4e5968]">{t("missing.tip3")}</span>
      </div>
      <BottomBar>
        <BottomButton href={back}>{t("missing.retry")}</BottomButton>
      </BottomBar>
    </>
  )
}
