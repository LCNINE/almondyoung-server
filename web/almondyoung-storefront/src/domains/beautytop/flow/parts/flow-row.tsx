import type { ReactNode } from "react"
import { useTranslations } from "next-intl"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"
import styles from "./flow.module.css"

type FlowRowProps = {
  className?: string
  title: ReactNode
  sub?: ReactNode
  href?: string
  onClick?: () => void
  locked?: boolean
  delay?: number
}

function Trailing({ locked }: { locked?: boolean }) {
  const t = useTranslations("beautytopFlow.common")

  if (locked)
    return (
      <>
        <span className="sr-only">{t("locked")}</span>
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#8b95a1"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="shrink-0"
        >
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      </>
    )

  return (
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
      className={cn(styles.arrow, "shrink-0")}
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  )
}

export function FlowRow({
  title,
  sub,
  href,
  onClick,
  locked,
  delay = 0,
  className: extra,
}: FlowRowProps) {
  const className = cn(
    styles.row,
    "mx-5 flex min-h-20 items-center gap-3 px-6 text-left",
    extra
  )
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[18px] font-bold">{title}</span>
        {sub && (
          <span className="text-[15px] leading-[22px] text-[#4e5968]">
            {sub}
          </span>
        )}
      </span>
      <Trailing locked={locked} />
    </>
  )

  if (href)
    return (
      <LocalizedClientLink
        href={href}
        className={className}
        style={{ animationDelay: `${delay}ms` }}
      >
        {body}
      </LocalizedClientLink>
    )

  return (
    <button
      type="button"
      onClick={onClick}
      className={className}
      style={{ animationDelay: `${delay}ms` }}
    >
      {body}
    </button>
  )
}
