import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import { FlowTitle } from "../parts/flow-title"
import styles from "../parts/flow.module.css"

function Bone({ className, delay }: { className: string; delay: number }) {
  return (
    <div
      className={cn(styles.skeleton, "rounded-[10px] bg-[#e5e8eb]", className)}
      style={{ animationDelay: `${delay}ms` }}
    />
  )
}

export function LoadingStep({ name }: { name?: string | null }) {
  const t = useTranslations("beautytopFlow.loading")

  return (
    <div aria-busy="true" className="flex flex-1 flex-col">
      <div className="h-14 shrink-0" />
      <FlowTitle
        title={
          name ? t.rich("title", { name, br: () => <br /> }) : t("titleNoName")
        }
        sub={t("sub")}
      />
      <div className="px-5 pt-7">
        <div className="flex flex-col gap-[14px] rounded-[24px] bg-[#f2f4f6] px-6 py-7">
          <Bone className="h-[18px] w-[60%]" delay={0} />
          <Bone className="h-14 w-[40%]" delay={150} />
          <Bone className="h-[18px] w-[75%]" delay={300} />
        </div>
      </div>
      <div className="flex flex-col gap-7 px-6 pt-7">
        <Bone className="h-5 w-[55%]" delay={450} />
        <Bone className="h-5 w-[70%]" delay={600} />
        <Bone className="h-5 w-[50%]" delay={750} />
      </div>
    </div>
  )
}
