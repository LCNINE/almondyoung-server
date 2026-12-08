import LocalizedClientLink from "@/components/shared/localized-client-link"
import { ChevronRight } from "lucide-react"
import { getTranslations } from "next-intl/server"
import Image from "next/image"

export interface SearchCategoryShortcutItem {
  /** "속눈썹펌 › 펌제" 또는 "펌제" */
  label: string
  href: string
  thumbnailUrl: string | null
}

/**
 * 검색어가 카테고리 이름과 같을 때 결과 최상단에 두는 카드. 그 카테고리 페이지로 보낸다.
 * 같은 이름의 카테고리가 여럿이면 카드도 여럿이다 — 부모 이름으로 가른다.
 */
export async function SearchCategoryShortcuts({
  items,
}: {
  items: SearchCategoryShortcutItem[]
}) {
  if (items.length === 0) return null
  const t = await getTranslations("search.categoryShortcut")

  return (
    <div className="mb-6 flex flex-col gap-2">
      {items.map((item) => (
        <LocalizedClientLink
          key={item.href}
          href={item.href}
          className="flex items-center gap-3 rounded-xl border border-border bg-white p-3 transition-colors hover:bg-muted md:gap-4 md:p-4"
        >
          {item.thumbnailUrl && (
            <span className="relative flex h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-border bg-white md:h-14 md:w-14">
              <Image
                src={item.thumbnailUrl}
                alt=""
                fill
                sizes="56px"
                className="object-cover"
              />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-foreground">
            {item.label}
          </span>
          <span className="flex shrink-0 items-center gap-0.5 text-[13px] font-medium text-mint-deep">
            {t("cta")}
            <ChevronRight className="h-4 w-4" />
          </span>
        </LocalizedClientLink>
      ))}
    </div>
  )
}
