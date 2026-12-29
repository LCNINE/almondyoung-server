import { FEATURES } from "@/lib/config/features"
import {
  CustomOrderNotice,
  CUSTOM_ORDER_NOTICE_PAGE_ID,
} from "@/domains/almond-template/components/custom-order-notice"
import {
  needsTemplateList,
  templateProductOf,
} from "@/domains/almond-template/lib/template-product"
import { isMadeToOrder } from "@/domains/almond-template/lib/customer-print-file"
import { listAlmondTemplates } from "@/lib/api/ugc/almond-templates"
import { ErrorBoundary } from "@/components/shared/error-boundary"
import {
  ProductQnaSkeleton,
  ProductReviewSkeleton,
} from "@/components/skeletons/product-detail-skeletons"
import type { ProductDetail } from "@/lib/types/ui/pim"
import { Customer } from "@/lib/types/ui/medusa"
import { isMembershipGroup } from "@/lib/utils/membership-group"
import { isDigitalProduct } from "@/lib/api/medusa/shipping-method-policy"
import { getIsOverseas } from "@/lib/utils/product-card"
import { HttpTypes } from "@medusajs/types"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense } from "react"
import { ImageGallery } from "../components/image-gallery"
import { hasPrintInfo, PrintInfo } from "../components/paper-preview/print-info"
import { PaperCompare } from "../components/paper-preview/paper-compare"
import { PrintDetail } from "../components/paper-preview/print-detail"
import { placeDescription } from "../components/paper-preview/template-addendum"
import { TemplateAddendumSection } from "../components/paper-preview/template-addendum-section"
import {
  choosesPaper,
  detailTemplateOf,
  paperTemplateOf,
  paperVariantOf,
} from "../components/paper-preview/paper"
import { ProductBreadcrumb } from "../components/breadcrumb"
import ProductActions from "../components/product-actions"
import { ProductInfoAccordion } from "../components/product-detail-info/product-info-accordion"
import ProductPreviewPrice from "../components/product-preview-price"
import { ProductShippingNotice } from "../components/product-shipping-notice"
import { SectionTabPanel } from "../components/section-nav"
import { ProductSummary } from "../components/product-summary"
import ProductActionsWrapper from "./product-actions-wrappers/product-actions-wrapper"
import { ProductDetailInfoWrapper } from "./product-actions-wrappers/product-detail-info-wrapper"
import { ReviewPreviewWrapper } from "./product-actions-wrappers/review-preview-wrapper"
import { QnaSectionWrapper } from "./product-actions-wrappers/qna-section-wrapper"
import { ReviewSectionWrapper } from "./product-actions-wrappers/review-section-wrapper"
import { SectionTabsWrapper } from "./product-actions-wrappers/section-tabs-wrapper"

type ProductTemplateProps = {
  product: HttpTypes.StoreProduct
  region: HttpTypes.StoreRegion
  countryCode: string
  customer: Customer | null
  pimDetail: ProductDetail | null
}

export async function ProductTemplate({
  product,
  region,
  countryCode,
  customer,
  pimDetail,
}: ProductTemplateProps) {
  if (!product || !product.id) {
    return notFound()
  }

  const t = await getTranslations("productDetail.section")
  // PIM 에 없는 상품(예: 렌탈)은 pimMasterId 가 없다. `as string` 으로 덮으면 undefined 가
  // 그대로 쿼리에 실려 리뷰·Q&A API 가 상세 진입마다 400 을 낸다 — 타입으로 드러낸다.
  const pimMasterId = product.metadata?.pimMasterId as string | undefined
  const isDigital = isDigitalProduct(product)
  const isOverseas = getIsOverseas(product)
  // null 은 조회 실패 — 빈 목록과 구분해 시안 id 를 구매 요청에 남긴다
  const templates =
    pimMasterId && needsTemplateList(pimMasterId)
      ? await listAlmondTemplates().catch(() => null)
      : []
  const printProduct = pimMasterId
    ? templateProductOf(pimMasterId, templates ?? [])
    : undefined
  const isCustomOrder =
    !!pimMasterId && isMadeToOrder(pimMasterId) && !!printProduct
  const paperTemplate = paperTemplateOf(pimMasterId ?? product.id, templates)
  const paperValues = product.options
    ?.flatMap((option) => option.values ?? [])
    .map(({ value }) => paperVariantOf(value))
    .filter((variant) => variant !== undefined)
  const detailTemplate = detailTemplateOf(pimMasterId ?? product.id, templates)
  const paperSummary = templates?.find((t) => t.id === detailTemplate?.id)
  const placement = placeDescription(
    pimDetail?.description,
    !!detailTemplate && !!paperSummary
  )
  // 용지를 고르는 종류는 용지 옵션이 있어야 3D 를 띄운다. 용지가 하나인 종류(미니배너·입간판·현수막)는 옵션 없이 띄운다
  const paper =
    paperTemplate && (!choosesPaper(paperTemplate.shape) || paperValues?.length)
      ? {
          templateId: paperTemplate.id,
          shape: paperTemplate.shape,
          fallbackVariant: paperValues?.[0] ?? "uncoated",
        }
      : undefined

  return (
    <div className="min-h-screen bg-white pt-6">
      <div className="mx-auto max-w-[1280px] px-[15px] xl:px-[32px]">
        <ProductBreadcrumb product={product} />

        <div className="py-2 xl:flex xl:items-start xl:gap-4">
          {/* 메인 콘텐츠 */}
          <main className="w-full min-w-0 flex-1 pb-24 xl:pb-0">
            <ImageGallery key={product.id} product={product} paper={paper} />

            {/* 모바일 상품 정보 */}
            <div className="xl:hidden">
              <ProductSummary
                brand={(product.metadata?.brand as string) ?? ""}
                productName={product.title ?? ""}
                productId={product.id}
                pimMasterId={pimMasterId}
                countryCode={countryCode}
                customer={customer}
                isDigital={isDigital}
                isOverseas={isOverseas}
                isPrimaryHeading
              >
                <ProductPreviewPrice
                  hasMembership={isMembershipGroup(customer?.groups)}
                  product={product}
                />
                <ProductShippingNotice product={product} />
              </ProductSummary>
              {isCustomOrder && (
                <CustomOrderNotice
                  id={CUSTOM_ORDER_NOTICE_PAGE_ID}
                  className="mt-5"
                />
              )}
            </div>

            <Suspense fallback={null}>
              <ReviewPreviewWrapper productId={pimMasterId} />
            </Suspense>

            <SectionTabsWrapper productId={pimMasterId}>
              {/* 상품 상세정보 Tab Panel — 데이터를 page 가 이미 await 하므로 별도
                  Suspense 없이 페이지 본문과 같은 청크로 렌더한다 (지연 스왑 1단계 제거) */}
              <SectionTabPanel value="detail">
                {paper && hasPrintInfo(paper.shape) && paperSummary ? (
                  <PrintInfo
                    shape={paper.shape}
                    size={paperSummary.size}
                    thumbnail={paperSummary.thumbnail}
                  />
                ) : (
                  paper &&
                  paper.shape !== "window" && (
                    <PaperCompare shape={paper.shape} />
                  )
                )}
                <ErrorBoundary fallback={<div>{t("loadDetailFail")}</div>}>
                  <ProductDetailInfoWrapper
                    pricedProduct={product}
                    pimDetail={pimDetail}
                    templateProduct={placement.templateProduct}
                    extra={
                      detailTemplate && paperSummary ? (
                        <PrintDetail
                          shape={detailTemplate.shape}
                          size={paperSummary.size}
                          thumbnail={paperSummary.thumbnail}
                          name={product.title ?? ""}
                          templateId={detailTemplate.id}
                          addendum={
                            placement.addendum && (
                              <TemplateAddendumSection
                                markdown={placement.addendum}
                                name={product.title ?? ""}
                              />
                            )
                          }
                        />
                      ) : undefined
                    }
                  />
                </ErrorBoundary>

                <ProductInfoAccordion
                  productMetadata={product.metadata}
                  isPrintProduct={!!printProduct || templates === null}
                  printKind={printProduct?.kind}
                />
              </SectionTabPanel>

              {/* 리뷰 Tab Panel */}
              <SectionTabPanel value="review">
                <ErrorBoundary fallback={<div>{t("loadReviewFail")}</div>}>
                  <Suspense fallback={<ProductReviewSkeleton />}>
                    <ReviewSectionWrapper
                      productId={pimMasterId}
                      countryCode={countryCode}
                    />
                  </Suspense>
                </ErrorBoundary>
              </SectionTabPanel>

              {/* Q&A Tab Panel — QnA 기능을 닫은 동안 미노출 */}
              {FEATURES.qna && pimMasterId && (
                <SectionTabPanel value="qna">
                  <Suspense fallback={<ProductQnaSkeleton />}>
                    <QnaSectionWrapper
                      productId={pimMasterId}
                      productName={product.title ?? ""}
                      productThumbnail={product.thumbnail ?? null}
                    />
                  </Suspense>
                </SectionTabPanel>
              )}
            </SectionTabsWrapper>
          </main>

          <div className="xl:sticky xl:top-[calc(var(--pdp-header-h)+32px)] xl:flex xl:h-[calc(100vh-var(--pdp-header-h)-32px)] xl:w-full xl:max-w-[480px] xl:min-w-[383px] xl:flex-col xl:overflow-hidden">
            <div className="hidden xl:flex xl:shrink-0 xl:flex-col">
              <ProductSummary
                brand={(product.metadata?.brand as string) ?? ""}
                productName={product.title ?? ""}
                productId={product.id}
                pimMasterId={pimMasterId}
                countryCode={countryCode}
                customer={customer}
                isDigital={isDigital}
                isOverseas={isOverseas}
              />
            </div>

            <Suspense
              fallback={
                <ProductActions
                  customer={customer}
                  product={product}
                  region={region}
                  disabled={false}
                  templates={templates}
                />
              }
            >
              <ProductActionsWrapper
                handle={product.handle!}
                region={region}
                countryCode={countryCode}
                customer={customer}
                templates={templates}
              />
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  )
}
