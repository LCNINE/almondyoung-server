import { Suspense } from "react"
import { getTranslations } from "next-intl/server"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { SiteBreadcrumb } from "@/components/shared/site-breadcrumb"
import { getSEOTags } from "@/lib/seo"
import { CsHeader } from "@/domains/cs/components/cs-header"
import { CsTabs, CsTabPanel } from "@/domains/cs/components/cs-tabs"
import { Faq } from "@/domains/cs/components/faq"
import { Inquiry } from "@/domains/cs/components/inquiry"
import { Notice } from "@/domains/cs/components/notice"
import { FEATURES } from "@/lib/config/features"
import { listProducts } from "@/lib/api/medusa/products"

export async function generateMetadata() {
  const t = await getTranslations("cs")
  return getSEOTags({
    title: t("metaTitle"),
    openGraph: {},
    extraTags: {},
  })
}

function CsTabsLoading() {
  return (
    <div className="flex h-12 w-full items-center justify-center border-b border-gray-200">
      <div className="h-4 w-24 animate-pulse rounded bg-gray-200" />
    </div>
  )
}

interface CsPageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{
    tab?: string
    productId?: string
    productName?: string
  }>
}

export default async function CsPage({ params, searchParams }: CsPageProps) {
  const { countryCode } = await params
  const tReport = await getTranslations("privacyIncidentReport")
  const { productId, productName } = await searchParams

  // 상품 문의 진입 시 productId 는 pimMasterId(문의에 저장되는 값)로 전달된다.
  // 상품명까지 같이 넘어오면(상품 상세 → 1:1 문의 경로) 재조회 없이 그대로 사용.
  // productName 없이 productId 만 있는 레거시/외부 진입은 handle 로 재조회해 보정.
  // QnA 기능을 닫은 동안에는 inquiry 패널 자체를 렌더하지 않으므로 조회도 생략.
  const productPromise: Promise<{ id: string; title: string } | undefined> =
    !FEATURES.qna || !productId
      ? Promise.resolve(undefined)
      : productName
        ? Promise.resolve({ id: productId, title: productName })
        : listProducts({
            countryCode,
            queryParams: { handle: productId },
          })
            .then(({ response }) => {
              const productData = response.products[0]
              const pimMasterId = productData?.metadata?.pimMasterId as
                | string
                | undefined
              return pimMasterId
                ? { id: pimMasterId, title: productData.title }
                : undefined
            })
            .catch(() => undefined)

  const product = await productPromise

  return (
    <div className="min-h-screen bg-white">
      <CsHeader />

      <div className="mx-auto max-w-[1280px] bg-white md:px-8">
        <div className="px-4 pt-4 md:px-0">
          <LocalizedClientLink
            href="/privacy-incident-report"
            className="text-foreground text-sm font-semibold underline"
          >
            {tReport("title")}
          </LocalizedClientLink>
        </div>
        <div className="px-4 pb-4 pt-4 md:px-0">
          <SiteBreadcrumb items={[{ label: "고객센터" }]} />
        </div>

        <Suspense fallback={<CsTabsLoading />}>
          <CsTabs>
            <CsTabPanel value="faq">
              <Faq />
            </CsTabPanel>

            {FEATURES.qna && (
              <CsTabPanel value="inquiry">
                <Inquiry product={product} />
              </CsTabPanel>
            )}

            <CsTabPanel value="notice">
              <Notice />
            </CsTabPanel>
          </CsTabs>
        </Suspense>
      </div>
    </div>
  )
}
