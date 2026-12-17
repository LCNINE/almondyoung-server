import type { ReactNode } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"
import { BrandMark } from "./brand-mark"
import styles from "./flow.module.css"

type FlowHeaderProps = {
  brand?: boolean
  back?: { href: string; label: string }
  right?: ReactNode
}

function Chevron({ size, color }: { size: number; color: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M15 5l-7 7 7 7" />
    </svg>
  )
}

export function FlowHeader({ brand, back, right }: FlowHeaderProps) {
  return (
    <div
      className={cn(
        "flex h-14 shrink-0 items-center justify-between",
        brand ? "pr-3 pl-6" : "px-2",
        brand && !right && "lg:h-8"
      )}
    >
      {brand && (
        <span className="lg:hidden">
          <BrandMark size="mobile" />
        </span>
      )}
      {back && (
        <>
          <LocalizedClientLink
            href={back.href}
            aria-label={back.label}
            className={cn(
              styles.press,
              "flex size-12 items-center justify-center rounded-full lg:hidden"
            )}
          >
            <Chevron size={24} color="#191f28" />
          </LocalizedClientLink>
          <LocalizedClientLink
            href={back.href}
            className={cn(
              styles.press,
              "hidden h-11 items-center gap-1 rounded-xl px-3 text-[15px] text-[#4e5968] hover:bg-[#f2f4f6] lg:flex"
            )}
          >
            <Chevron size={18} color="#4e5968" />
            {back.label}
          </LocalizedClientLink>
        </>
      )}
      {right && <span className="ml-auto">{right}</span>}
    </div>
  )
}

export function HeaderLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <LocalizedClientLink
      href={href}
      className={cn(
        styles.press,
        "flex h-11 items-center rounded-xl px-3 text-[15px] text-[#4e5968] hover:bg-[#f2f4f6]"
      )}
    >
      {children}
    </LocalizedClientLink>
  )
}
