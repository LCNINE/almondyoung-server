"use client"

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { listCategories } from "@/lib/api/medusa/categories"
import { StoreProductCategoryTree } from "@/lib/types/medusa-category"
import { AlertCircle, ArrowUpRight, ChevronRight } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState, useTransition } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { CategoryList } from "./category-list"
import { CategoryListSkeleton } from "./category-list-skeleton"

const EXTERNAL_SHORTCUTS = [
  { key: "almondyoungPlay", href: "https://www.almondyoungplay.com/" },
  { key: "dabeau", href: "https://dabeau.kr" },
] as const

interface CategorySheetProps {
  trigger: React.ReactNode
}

export function CategorySheet({ trigger }: CategorySheetProps) {
  const [open, setOpen] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [categories, setCategories] = useState<StoreProductCategoryTree[]>([])
  const [isError, setIsError] = useState(false)
  const t = useTranslations("categorySheet")
  const tCategories = useTranslations("categories")
  const tQuickLinks = useTranslations("header.quickLinks")

  useEffect(() => {
    if (!open || categories.length > 0) return
    startTransition(async () => {
      try {
        const list = await listCategories({ parent_category_id: "null" })
        setCategories(list)
        setIsError(false)
      } catch (err) {
        console.error(err)
        setIsError(true)
      }
    })
  }, [open, categories.length])

  const closeSheet = () => setOpen(false)

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className="cursor-pointer" asChild>
        {trigger}
      </SheetTrigger>

      <SheetContent
        side="left"
        className="z-999 flex w-[85%] max-w-[400px] flex-col border-none bg-white p-0 outline-none"
      >
        <SheetHeader className="border-b border-gray-100 px-5 py-4 text-left">
          <SheetTitle className="text-[17px] font-bold">
            {t("title")}
          </SheetTitle>
          <SheetDescription className="sr-only">{t("title")}</SheetDescription>
        </SheetHeader>

        <nav
          aria-label={t("shortcuts")}
          className="scrollbar-hide flex gap-2 overflow-x-auto border-b border-gray-100 px-5 py-3"
        >
          <LocalizedClientLink
            href="/beautytop"
            onClick={closeSheet}
            className="bg-header-background flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold text-white"
          >
            {tQuickLinks("beautytop")}
            <span className="text-pink-deep text-[10px] font-bold">NEW</span>
          </LocalizedClientLink>
          {EXTERNAL_SHORTCUTS.map((link) => (
            <a
              key={link.key}
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className="bg-secondary text-foreground flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[13px] font-medium"
            >
              {t(link.key)}
              <ArrowUpRight aria-hidden className="h-3.5 w-3.5 opacity-60" />
            </a>
          ))}
        </nav>

        {/* 샵매매는 Medusa 카테고리가 아니라 자체 게시판이라 아래 목록에 안 섞인다 */}
        <LocalizedClientLink
          href="/shop-trade"
          onClick={closeSheet}
          className="flex items-center justify-between border-b border-gray-100 px-5 py-3.5 text-[14px] font-medium text-[#333] transition-colors active:bg-gray-50"
        >
          {tCategories("shop-trade")}
          <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
        </LocalizedClientLink>

        {isError ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <AlertCircle
              className="mb-4 h-10 w-10 text-red-200"
              strokeWidth={1.5}
            />
            <p className="text-[12px] leading-relaxed text-gray-400">
              {t("errorLine1")}
              <br />
              {t("errorLine2")}
            </p>
          </div>
        ) : isPending && categories.length === 0 ? (
          <CategoryListSkeleton />
        ) : (
          <CategoryList categories={categories} onNavigate={closeSheet} />
        )}
      </SheetContent>
    </Sheet>
  )
}
