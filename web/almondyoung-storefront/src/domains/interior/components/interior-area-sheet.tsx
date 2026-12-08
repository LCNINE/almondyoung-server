"use client"

import { useState } from "react"
import { ChevronDown } from "lucide-react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import {
  InteriorFilterRow,
  type InteriorFilterOption,
} from "./interior-filter-row"

interface InteriorAreaSheetProps {
  title: string
  triggerLabel: string
  options: InteriorFilterOption[]
  clearHref?: string
  clearLabel: string
  ctaLabel: string
}

// 항목을 누르면 목록이 뒤에서 바로 바뀌고, 시트는 아래 버튼으로 닫는다
export function InteriorAreaSheet({
  title,
  triggerLabel,
  options,
  clearHref,
  clearLabel,
  ctaLabel,
}: InteriorAreaSheetProps) {
  const [open, setOpen] = useState(false)
  const picked = options.some((option) => option.active)

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          className={cn(
            "bg-background flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-[13px]",
            picked
              ? "border-ink text-foreground font-bold"
              : "border-border text-ink font-medium"
          )}
        >
          {picked && (
            <span
              aria-hidden="true"
              className="bg-primary size-1.5 rounded-full"
            />
          )}
          {triggerLabel}
          <ChevronDown aria-hidden="true" className="size-3" />
        </button>
      </SheetTrigger>
      <SheetContent
        side="bottom"
        className="gap-0 rounded-t-2xl px-5 pt-2 pb-[calc(env(safe-area-inset-bottom)+24px)] [&>button:first-child]:hidden"
      >
        <div
          aria-hidden="true"
          className="bg-border mx-auto mb-3 h-1 w-9 rounded-full"
        />
        <div className="border-border-muted flex items-center border-b pb-2">
          <SheetTitle className="text-foreground text-[17px] font-bold">
            {title}
          </SheetTitle>
          {clearHref && (
            <LocalizedClientLink
              href={clearHref}
              scroll={false}
              className="text-ink ml-auto text-[13px] underline"
            >
              {clearLabel}
            </LocalizedClientLink>
          )}
        </div>
        <SheetDescription className="sr-only">{title}</SheetDescription>
        <ul>
          {options.map((option) => (
            <InteriorFilterRow key={option.key} option={option} large />
          ))}
        </ul>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="bg-primary mt-4 h-[52px] w-full rounded-xl text-[16px] font-bold text-white"
        >
          {ctaLabel}
        </button>
      </SheetContent>
    </Sheet>
  )
}
