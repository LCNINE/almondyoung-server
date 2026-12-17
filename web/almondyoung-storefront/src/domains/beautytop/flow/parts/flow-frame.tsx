import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { BrandMark } from "./brand-mark"

export const CARD_PANEL =
  "lg:relative lg:mt-4 lg:mb-4 lg:h-[min(784px,calc(100dvh-96px))] lg:w-[520px] lg:flex-none lg:overflow-y-auto lg:rounded-[24px]"

type FlowFrameProps = {
  variant?: "card" | "wide"
  shopName?: string
  children: ReactNode
}

export function FlowFrame({
  variant = "card",
  shopName,
  children,
}: FlowFrameProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-white break-keep text-[#191f28] lg:items-center lg:bg-[#f2f4f6]">
      <div className="hidden h-16 shrink-0 justify-center self-stretch border-b border-[#e5e8eb] bg-white lg:flex">
        <div className="flex w-[1080px] items-center justify-between">
          <BrandMark size="pc" />
          {shopName && (
            <span className="text-[15px] text-[#4e5968]">{shopName}</span>
          )}
        </div>
      </div>
      <main
        className={cn(
          "flex flex-1 flex-col bg-white",
          variant === "card" ? CARD_PANEL : "lg:flex-row lg:self-stretch"
        )}
      >
        {children}
      </main>
    </div>
  )
}

export function CardPanel({ children }: { children: ReactNode }) {
  return (
    <div className={cn("flex flex-1 flex-col lg:mx-auto", CARD_PANEL)}>
      {children}
    </div>
  )
}
