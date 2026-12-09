"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useEffect, useState, useTransition } from "react"
import { useTranslations } from "next-intl"
import { Skeleton } from "@/components/ui/skeleton"
import { listPublicNotices } from "@/lib/api/pim/notices"
import { cn } from "@/lib/utils"
import { sanitizeNoticeHtml } from "@/lib/utils/sanitize-html"
import { DATE_FORMATS, formatDate } from "@/lib/utils/format-date"
import type { NoticeCategory } from "@/lib/types/dto/notice"
import type { NoticeCategoryFilter, NoticeItem } from "@/lib/types/ui/notice"

const CATEGORY_QUERY_KEY = "notice-category"
const NOTICE_QUERY_KEY = "noticeId"

const NOTICE_FILTER_VALUES: NoticeCategoryFilter[] = [
  "all",
  "general",
  "event",
  "delivery",
  "service",
]

const NOTICE_CATEGORY_VALUES: NoticeCategory[] = [
  "general",
  "event",
  "delivery",
  "service",
]

function isNoticeCategory(value: string | null): value is NoticeCategory {
  return (
    value !== null && NOTICE_CATEGORY_VALUES.includes(value as NoticeCategory)
  )
}

function isHighlighted(item: NoticeItem) {
  return item.isPinned || item.badge === "important" || item.badge === "urgent"
}

// 어드민 에디터는 소제목을 굵은 문단 하나로 적는다. 본문과 구분되게 소제목으로 올린다.
function promoteBoldParagraphs(html: string) {
  return html.replace(/<p>\s*<strong>([^<]+)<\/strong>\s*<\/p>/g, "<h3>$1</h3>")
}

// 한 문단에 여러 문장이 이어 붙어 있으면 읽기 어렵다. 문장이 끝나는 곳마다 줄을 바꾼다.
function breakSentences(html: string) {
  return html
    .replace(/([다요]\.)(<\/strong>)?\s+(?=[^\s<])/g, "$1$2<br>")
    .replace(/:<\/strong>\s+/g, ":</strong><br>")
}

function CategoryLabel({ category }: { category: NoticeCategory }) {
  const tCat = useTranslations("cs.notice.categories")

  return (
    <span className="text-muted-foreground w-14 shrink-0 text-sm">
      {tCat(category)}
    </span>
  )
}

function CategoryFilter({
  selected,
  onChange,
}: {
  selected: NoticeCategoryFilter
  onChange: (next: NoticeCategoryFilter) => void
}) {
  const t = useTranslations("cs.notice")
  const tCat = useTranslations("cs.notice.categories")

  return (
    <div
      role="group"
      aria-label={t("ariaCategory")}
      className="mb-8 grid grid-cols-5 border-t border-l border-neutral-300"
    >
      {NOTICE_FILTER_VALUES.map((value) => {
        const isActive = selected === value

        return (
          <button
            key={value}
            type="button"
            aria-pressed={isActive}
            onClick={() => onChange(value)}
            className={cn(
              "h-11 border-r border-b border-neutral-300 text-sm transition-colors",
              "focus-visible:ring-2 focus-visible:ring-black/30 focus-visible:outline-none focus-visible:ring-inset",
              isActive
                ? "bg-white font-bold text-neutral-900 shadow-[inset_0_0_0_2px_#262626]"
                : "bg-white text-neutral-600 hover:bg-neutral-50"
            )}
          >
            {tCat(value)}
          </button>
        )
      })}
    </div>
  )
}

function NoticeDetail({
  item,
  onBack,
}: {
  item: NoticeItem
  onBack: () => void
}) {
  const t = useTranslations("cs.notice")
  const tCat = useTranslations("cs.notice.categories")

  return (
    <article className="px-4 pt-8 pb-16 md:px-0">
      <header className="border-t-2 border-b border-neutral-800 border-b-neutral-200 px-1 py-6 md:px-4">
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{tCat(item.category)}</span>
          {isHighlighted(item) && (
            <span className="font-bold text-neutral-900">
              {t(item.badge === "urgent" ? "badge.urgent" : "badge.important")}
            </span>
          )}
        </div>
        <h2 className="text-xl leading-snug font-bold text-neutral-900 md:text-[22px]">
          {item.title}
        </h2>
        <p className="mt-3 text-sm text-neutral-500">
          {formatDate(item.createdAt, DATE_FORMATS.KO_DOT)}
        </p>
      </header>

      <div
        className="notice-body px-1 py-10 md:px-4"
        dangerouslySetInnerHTML={{
          __html: breakSentences(
            promoteBoldParagraphs(sanitizeNoticeHtml(item.content))
          ),
        }}
      />

      <div className="flex justify-center border-t border-neutral-200 pt-8">
        <button
          type="button"
          onClick={onBack}
          className="h-12 w-40 rounded border border-neutral-800 text-[15px] font-bold text-neutral-800 transition-colors hover:bg-neutral-50"
        >
          {t("list")}
        </button>
      </div>
    </article>
  )
}

function NoticeRow({
  item,
  number,
  onSelect,
}: {
  item: NoticeItem
  number: number
  onSelect: () => void
}) {
  const t = useTranslations("cs.notice")
  const highlighted = isHighlighted(item)
  const date = formatDate(item.createdAt, DATE_FORMATS.KO_DOT)

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-4 px-2 py-5 text-left transition-colors hover:bg-neutral-50 md:px-0"
      >
        <span
          className={cn(
            "hidden w-16 shrink-0 text-center text-sm md:block",
            highlighted ? "font-bold text-neutral-900" : "text-neutral-500"
          )}
        >
          {highlighted
            ? t(item.badge === "urgent" ? "badge.urgent" : "badge.important")
            : number}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-3">
            <CategoryLabel category={item.category} />
            <span
              className={cn(
                "line-clamp-2 text-[15px] leading-snug text-neutral-900",
                highlighted && "font-bold"
              )}
            >
              {item.title}
            </span>
          </span>
          <span className="mt-1.5 block text-xs text-neutral-400 md:hidden">
            {date}
          </span>
        </span>
        <span className="hidden w-28 shrink-0 text-center text-sm text-neutral-500 md:block">
          {date}
        </span>
      </button>
    </li>
  )
}

export function Notice() {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const t = useTranslations("cs.notice")

  const initialCategory: NoticeCategoryFilter = (() => {
    const v = searchParams.get(CATEGORY_QUERY_KEY)
    return isNoticeCategory(v) ? v : "all"
  })()

  const [selectedCategory, setSelectedCategory] =
    useState<NoticeCategoryFilter>(initialCategory)
  const [notices, setNotices] = useState<NoticeItem[] | null>(null)
  // 팝업의 "자세히 보기" 등 외부 링크가 특정 공지를 바로 열 수 있게 한다.
  const [selectedNoticeId, setSelectedNoticeId] = useState<string | null>(
    searchParams.get(NOTICE_QUERY_KEY)
  )
  const [hasError, setHasError] = useState(false)
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    startTransition(async () => {
      try {
        setHasError(false)
        const apiCategory =
          selectedCategory === "all" ? undefined : selectedCategory
        const data = await listPublicNotices(apiCategory)
        setNotices(data)
      } catch {
        setHasError(true)
      }
    })
  }, [selectedCategory])

  const handleCategoryChange = (next: NoticeCategoryFilter) => {
    if (next === selectedCategory) return

    setSelectedCategory(next)
    setSelectedNoticeId(null)

    const params = new URLSearchParams(searchParams.toString())
    if (next === "all") {
      params.delete(CATEGORY_QUERY_KEY)
    } else {
      params.set(CATEGORY_QUERY_KEY, next)
    }
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }

  const selectedItem = notices?.find((item) => item.id === selectedNoticeId)

  if (selectedItem) {
    return (
      <NoticeDetail
        item={selectedItem}
        onBack={() => setSelectedNoticeId(null)}
      />
    )
  }

  return (
    <div className="px-4 py-8 md:px-0">
      <h2 className="sr-only">{t("title")}</h2>
      <CategoryFilter
        selected={selectedCategory}
        onChange={handleCategoryChange}
      />

      {isPending || (notices === null && !hasError) ? (
        <ul
          aria-live="polite"
          aria-busy="true"
          className="divide-y divide-neutral-200 border-y border-t-2 border-neutral-200 border-t-neutral-800"
        >
          {Array.from({ length: 5 }).map((_, index) => (
            <li key={index} className="flex items-center gap-4 px-2 py-5">
              <Skeleton className="h-6 w-12" />
              <Skeleton className="h-4 flex-1" />
            </li>
          ))}
        </ul>
      ) : hasError ? (
        <div className="border-y border-t-2 border-neutral-200 border-t-neutral-800 py-16 text-center text-sm text-neutral-500">
          {t("loadFail")}
        </div>
      ) : !notices || notices.length === 0 ? (
        <div className="border-y border-t-2 border-neutral-200 border-t-neutral-800 py-16 text-center text-sm text-neutral-500">
          {selectedCategory === "all" ? t("emptyAll") : t("emptyCategory")}
        </div>
      ) : (
        <div className="border-t-2 border-neutral-800">
          <div className="hidden items-center gap-4 border-b border-neutral-300 py-4 text-sm font-bold text-neutral-700 md:flex">
            <span className="w-16 text-center">{t("colNo")}</span>
            <span className="flex-1 text-center">{t("colTitle")}</span>
            <span className="w-28 text-center">{t("colDate")}</span>
          </div>
          <ul className="divide-y divide-neutral-200 border-b border-neutral-200">
            {notices.map((item, index) => (
              <NoticeRow
                key={item.id}
                item={item}
                number={notices.length - index}
                onSelect={() => setSelectedNoticeId(item.id)}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
