import Footer from "@/components/layout/footer"
import { FooterGate } from "@/components/layout/footer/footer-gate"
import { BottomNavigation } from "@/components/layout/nav/bottom-nav"
import { ObservabilityProvider } from "@/components/providers/observability-provider"
import { FloatingButtons } from "@/components/shared/custom-buttons/floating-buttons"
import { PaginationKeyboard } from "@/components/shared/pagination/pagination-keyboard"
import { PushNotificationProvider } from "@/components/providers/push-notification-provider"
import { CartProvider } from "@/contexts/cart-context"
import { ShippingGroupsProvider } from "@/contexts/shipping-groups-context"
import { UserProvider } from "@/contexts/user-context"
import { getMyProfile } from "@/lib/api/users/profile"
import "@/styles/globals.css"
import { retrieveCart } from "@lib/api/medusa/cart"
import { listShippingGroups } from "@lib/api/medusa/shipping-groups"
import { CustomThemeProvider } from "@lib/providers/custom-theme-provider"
import { QueryProvider } from "@lib/providers/query-provider"
import { ThemeProvider } from "@lib/providers/theme-provider"
import { getSEOTags, renderSchemaTags } from "@lib/seo"
import { Metadata, Viewport } from "next"
import Script from "next/script"
import { NextIntlClientProvider } from "next-intl"
import { getLocale, getMessages } from "next-intl/server"
import { OverlayProvider } from "overlay-kit"
import { Toaster } from "sonner"
import { CartAddedToastHost } from "@/components/shared/cart-added-toast"

export const metadata: Metadata = getSEOTags({
  title: {
    default: "아몬드영 | 미용재료 MRO 쇼핑몰",
    template: "%s | 아몬드영",
  },
  description: "미용 전문가를 위한 최저가 쇼핑몰",
  openGraph: {
    title: "아몬드영 | 미용재료 MRO 쇼핑몰",
    description: "미용 전문가를 위한 최저가 쇼핑몰",
  },
  extraTags: {
    manifest: "/site.webmanifest",
    icons: {
      shortcut: "https://almondyoung.com/favicon.ico?v=2",
    },
    verification: {
      other: {
        "naver-site-verification": "69e04fcac2c79540f2b81700d996e0b1733d1444",
      },
    },
  },
})

// viewport-fit=cover: fixed bottom-0 요소가 홈 인디케이터 영역까지 덮도록 +
// env(safe-area-inset-*) 값이 실제로 채워지도록 함
export const viewport: Viewport = {
  viewportFit: "cover",
}

export default async function RootLayout(props: { children: React.ReactNode }) {
  const [userDetailInfo, cart, locale, messages, shippingGroups] =
    await Promise.all([
      getMyProfile().catch(() => null),
      retrieveCart(undefined, undefined, "no-store").catch(() => null),
      getLocale(),
      getMessages(),
      listShippingGroups(),
    ])

  // GA4 — NEXT_PUBLIC_GA_ID 는 live 빌드에만 주입된다(dev 데이터 오염 방지).
  const gaId = process.env.NEXT_PUBLIC_GA_ID
  const clarityId = process.env.NEXT_PUBLIC_CLARITY_ID

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        {/* globals.css 안의 @import 로 두면 메인 CSS 를 다 받은 뒤에야 요청이 나가 첫 표시가 한 단계 밀린다 */}
        <link
          rel="preconnect"
          href="https://cdn.jsdelivr.net"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard-dynamic-subset.min.css"
        />
      </head>
      <body
        suppressHydrationWarning
        className="overflow-x-clip [scrollbar-gutter:stable_both-edges]"
      >
        {gaId && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
              strategy="afterInteractive"
            />
            <Script id="ga4-init" strategy="afterInteractive">
              {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}');`}
            </Script>
          </>
        )}
        {clarityId && (
          <Script id="clarity-init" strategy="afterInteractive">
            {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${clarityId}");`}
          </Script>
        )}
        <NextIntlClientProvider locale={locale} messages={messages}>
          <QueryProvider>
            <OverlayProvider>
              <UserProvider initialUser={userDetailInfo}>
                <ObservabilityProvider />
                <PaginationKeyboard />
                <PushNotificationProvider />
                <CartProvider initialCart={cart}>
                  <ShippingGroupsProvider groups={shippingGroups}>
                    <ThemeProvider
                      attribute="class"
                      defaultTheme="light"
                      enableSystem={false}
                      disableTransitionOnChange
                    >
                      <CustomThemeProvider>
                        <div className="relative">
                          {props.children}

                          <FloatingButtons />
                        </div>
                        <Toaster />
                        <CartAddedToastHost />
                      </CustomThemeProvider>
                    </ThemeProvider>
                    <BottomNavigation />
                  </ShippingGroupsProvider>
                </CartProvider>
              </UserProvider>
              <FooterGate>
                <Footer />
              </FooterGate>
              {renderSchemaTags()}
            </OverlayProvider>
          </QueryProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
