import { Suspense } from "react"
import { CategoryDropdown } from "@/components/category/dropdown"
import { AutoHideHeader } from "@/components/layout/header/auto-hide-header"
import { LanguageSwitcher } from "@/components/layout/header/language-switcher"
import { SearchCombobox } from "@/components/search/search-combobox"
import { SearchSheet } from "@/components/search/search-sheet"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { HomeQuickLinks } from "@/domains/home/components/quick-links"
import { listMenuCategoriesCached } from "@/lib/data/category"
import { getTranslations } from "next-intl/server"
import Image from "next/image"
import { SHOP_PROMO_BADGE_URL } from "../header-links"
import { HeaderSeasonTheme } from "../season-theme"
import { Logo } from "./logo"
import { AccountMenu } from "./user-actions"
import { MobileAuthLinks, UserInfo } from "./user-info"
import { TopNoticeBar } from "../top-notice-bar"

type Categories = Awaited<ReturnType<typeof listMenuCategoriesCached>>

type MainHeaderProps = {
  /** 장바구니처럼 결제에 집중하는 화면은 끈다 */
  showSeasonTheme?: boolean
}

export async function MainHeader({ showSeasonTheme = true }: MainHeaderProps) {
  const t = await getTranslations("header.utility")
  let categories: Categories = []

  try {
    categories = await listMenuCategoriesCached()
  } catch (error) {
    console.error("[MainHeader] Failed to load categories:", error)
  }

  return (
    <>
      <div aria-hidden className="grid h-[3px] grid-cols-[5fr_3fr]">
        <i className="bg-mint" />
        <i className="bg-yellow-20" />
      </div>

      <TopNoticeBar />

      <AutoHideHeader className="bg-header-background data-scrolled:bg-header-background/88 xl:border-header-border sticky top-0 z-40 overflow-visible data-scrolled:shadow-[0_2px_8px_rgba(0,0,0,0.13)] xl:border-b">
        <div className="xl:hidden">
          <div className="flex h-8 items-center justify-end gap-3 border-b border-white/10 px-3 text-[12px] text-white/85 group-data-scrolled/header:text-white">
            <MobileAuthLinks />
            <LocalizedClientLink href="/cs?tab=notice">
              {t("support")}
            </LocalizedClientLink>
            <LocalizedClientLink href="/privacy-incident-report">
              {t("privacyIncidentReport")}
            </LocalizedClientLink>
          </div>

          <div className="flex items-center justify-between gap-3 px-3 pt-2">
            <Logo />
            <AccountMenu />
          </div>

          <div className="px-3 pt-2 pb-3">
            <div data-snow-depth="12">
              <SearchCombobox inputClassName="border-primary h-10 rounded-none border-2 bg-white py-2 pr-20 pl-4 text-[13px] focus-visible:ring-0" />
            </div>
          </div>
        </div>

        <div className="hidden xl:block">
          <div className="container mx-auto max-w-[1280px] px-[32px]">
            <div className="flex items-center justify-end gap-3 py-1.5 text-xs text-white/80 group-data-scrolled/header:text-white">
              <UserInfo />

              <LocalizedClientLink
                href="/mypage/order/list"
                className="transition-colors hover:text-white"
              >
                {t("shipping")}
              </LocalizedClientLink>

              <LocalizedClientLink
                href="/cs?tab=notice"
                className="transition-colors hover:text-white"
              >
                {t("support")}
              </LocalizedClientLink>

              <LocalizedClientLink
                href="/privacy-incident-report"
                className="transition-colors hover:text-white"
              >
                {t("privacyIncidentReport")}
              </LocalizedClientLink>

              <LanguageSwitcher />
            </div>

            <div className="flex items-stretch gap-5 pt-2.5">
              <div data-snow-depth="17" className="flex w-[116px] shrink-0">
                <CategoryDropdown
                  categories={categories}
                  variant="headerTile"
                />
              </div>

              <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
                <div className="flex items-center gap-5">
                  <Logo />

                  <div
                    data-snow-depth="15"
                    className="w-full max-w-3xl min-w-[300px]"
                  >
                    <SearchCombobox inputClassName="border-primary rounded-none border-2 bg-white focus-visible:ring-0" />
                  </div>

                  <div className="shrink-0">
                    <AccountMenu />
                  </div>
                </div>

                <div className="flex items-center gap-5">
                  <div className="min-w-0 flex-1">
                    <HomeQuickLinks variant="desktopHeader" />
                  </div>
                  <LocalizedClientLink
                    href="/almond-template/landing"
                    data-snow-depth="11"
                    data-snow-inset="9"
                    className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white pr-3 pl-1 text-[16px] leading-none font-black text-black shadow-sm transition-opacity hover:opacity-90"
                  >
                    <Image
                      src={SHOP_PROMO_BADGE_URL}
                      alt=""
                      width={24}
                      height={24}
                      className="rounded-full"
                    />
                    {t("almondTemplateWord")}
                  </LocalizedClientLink>
                </div>
              </div>
            </div>
          </div>
        </div>

        <SearchSheet />
        {showSeasonTheme && (
          <Suspense fallback={null}>
            <HeaderSeasonTheme />
          </Suspense>
        )}
      </AutoHideHeader>
    </>
  )
}
