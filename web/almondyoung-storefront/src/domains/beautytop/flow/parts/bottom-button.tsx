import type { ReactNode } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"
import styles from "./flow.module.css"

type BottomButtonProps = {
  children: ReactNode
  href?: string
  onClick?: () => void
  disabled?: boolean
  tone?: "primary" | "gray"
  type?: "button" | "submit"
}

export function buttonClass(
  tone: "primary" | "gray" = "primary",
  disabled?: boolean
) {
  return cn(
    styles.press,
    "flex h-14 w-full items-center justify-center rounded-2xl text-[17px] font-bold",
    tone === "primary"
      ? "bg-[#1b64da] text-white"
      : "bg-[#f2f4f6] text-[#4e5968]",
    disabled && "pointer-events-none opacity-30"
  )
}

export function BottomButton({
  children,
  href,
  onClick,
  disabled,
  tone,
  type = "button",
}: BottomButtonProps) {
  if (href && !disabled)
    return (
      <LocalizedClientLink href={href} className={buttonClass(tone)}>
        {children}
      </LocalizedClientLink>
    )

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={buttonClass(tone, disabled)}
    >
      {children}
    </button>
  )
}

export function BottomBar({ children }: { children: ReactNode }) {
  return <div className="mt-auto flex gap-2 px-5 pt-4 pb-6">{children}</div>
}
