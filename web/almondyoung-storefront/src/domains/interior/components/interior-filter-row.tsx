import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"

export interface InteriorFilterOption {
  key: string
  label: string
  count: number
  href: string
  active: boolean
}

interface InteriorFilterRowProps {
  option: InteriorFilterOption
  large?: boolean
}

export function InteriorFilterRow({ option, large }: InteriorFilterRowProps) {
  const none = option.count === 0 && !option.active

  return (
    <li>
      <LocalizedClientLink
        href={option.href}
        scroll={false}
        aria-current={option.active ? "page" : undefined}
        className={cn(
          "flex items-center hover:underline",
          large ? "h-12 gap-3 text-[15px]" : "h-9 gap-2.5 text-[14px]",
          option.active
            ? "text-foreground font-bold"
            : none
              ? "text-[#b0b3ba]"
              : "text-ink"
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "bg-background shrink-0 rounded-full",
            large ? "size-5" : "size-[18px]",
            option.active
              ? "border-primary border-[6px]"
              : "border-border border-[1.5px]"
          )}
        />
        {option.label}
        <span
          className={cn(
            "ml-auto pl-2 text-[13px]",
            option.active
              ? "text-ink font-medium"
              : none
                ? "font-normal text-[#b0b3ba]"
                : "text-muted-foreground font-normal"
          )}
        >
          {option.count}
        </span>
      </LocalizedClientLink>
    </li>
  )
}
