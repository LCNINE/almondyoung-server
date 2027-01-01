"use client"

import { ChevronDown, ChevronUp } from "lucide-react"
import Image from "next/image"
import { type ReactNode, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import {
  type ProductInfoKey,
  toProductInfoRows,
} from "@packages/product-description/product-info-rows"
import { cn } from "@lib/utils"
import { Button } from "@/components/ui/button"
import { useIntersection } from "@/hooks/use-intersection"
import { ProductDescriptionLayout } from "./product-description-layout"
import { ProductDescriptionMarkdown } from "./product-description-markdown"
import { shouldShowFloatingCollapse } from "./floating-collapse"
import { optimizeDescriptionHtmlImages } from "./description-html-images"
import { bottomDetail } from "../paper-preview/template-addendum"

type ProductInfo = {
  productNumber?: string
  weight?: string
  dimensions?: string
  origin?: string
  capacity?: string
  composition?: string
  expirationDate?: string
  manufacturer?: string
  brand?: string
  material?: string
  usage?: string
  [key: string]: string | undefined
}

type Props = {
  productInfo: ProductInfo
  /** 어드민 상세설명 에디터가 저장하는 마크다운 (최우선) */
  description?: string
  descriptionHtml?: string
  descriptionLayout?: "photo" | null
  detailImages: string[]
  productName: string
  primaryImage?: string | null
  /** 상세 설명 앞에 붙는 본문(아몬드템플릿 인쇄 상품의 제작 안내 등) */
  extra?: ReactNode
  /** 템플릿 상품이면 마크다운 설명은 extra 가 품고 있어 아래에 다시 그리지 않는다 */
  templateProduct?: boolean
}

const COLLAPSED_HEIGHT = 500

const INFO_LABELS = {
  productNumber: "fieldProductNumber",
  weight: "fieldWeight",
  dimensions: "fieldDimensions",
  origin: "fieldOrigin",
  capacity: "fieldCapacity",
  composition: "fieldComposition",
  expirationDate: "fieldExpirationDate",
  manufacturer: "fieldManufacturer",
  brand: "fieldBrand",
  material: "fieldMaterial",
  usage: "fieldUsage",
} as const satisfies Record<ProductInfoKey, string>

export function ProductDetailInfo({
  productInfo,
  description,
  descriptionHtml,
  descriptionLayout,
  detailImages,
  productName,
  primaryImage,
  extra,
  templateProduct = false,
}: Props) {
  const t = useTranslations("productDetail.info")
  const [isExpanded, setIsExpanded] = useState(false)
  // React 19 는 {__html} 객체가 새로 만들어지면 같은 문자열이어도 innerHTML 을 다시 써서 이미지가 접혔다 펴진다
  const descriptionHtmlProps = useMemo(
    () => ({
      __html: descriptionHtml
        ? optimizeDescriptionHtmlImages(descriptionHtml)
        : "",
    }),
    [descriptionHtml]
  )

  const sectionRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLDivElement>(null)

  const contentVisible = useIntersection(contentRef)
  const triggerFullyVisible = useIntersection(triggerRef, "0px", 1)
  const showFloatingCollapse = shouldShowFloatingCollapse({
    isExpanded,
    contentVisible,
    triggerFullyVisible,
  })

  const handleFloatingCollapse = () => {
    setIsExpanded(false)
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const bottom = bottomDetail({ templateProduct, description, descriptionHtml })

  return (
    <article
      ref={sectionRef}
      className="scroll-mt-20 bg-white px-0 py-6 md:px-6"
    >
      <div className="pd-layout pd-info">
        <details className="pd-fold">
          <summary>
            <h3>{t("title")}</h3>
          </summary>
          <div>
            <table>
              <tbody>
                {toProductInfoRows(productInfo).map(({ key, value }) => (
                  <tr key={key}>
                    <th scope="row">{t(INFO_LABELS[key])}</th>
                    <td>{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      {/* 상품 상세 정보 (접힘/펼침) */}
      <div className="relative mt-8">
        <div
          ref={contentRef}
          className={cn(
            "overflow-hidden transition-all duration-300",
            !isExpanded && "max-h-[500px]"
          )}
          style={isExpanded ? undefined : { maxHeight: COLLAPSED_HEIGHT }}
        >
          {extra}
          {bottom === "markdown" && description ? (
            <section>
              <h4 className="sr-only">{t("detailSrTitle")}</h4>
              {descriptionLayout === "photo" ? (
                <ProductDescriptionLayout
                  markdown={description}
                  imageAltFallback={productName}
                  primaryImage={primaryImage}
                />
              ) : (
                <ProductDescriptionMarkdown
                  markdown={description}
                  imageAltFallback={productName}
                />
              )}
            </section>
          ) : bottom === "html" ? (
            <section>
              <h4 className="sr-only">{t("detailSrTitle")}</h4>
              <div
                className="prose max-w-none"
                dangerouslySetInnerHTML={descriptionHtmlProps}
              />
            </section>
          ) : bottom === "images" ? (
            <section className="space-y-4">
              <h4 className="sr-only">{t("detailImagesSrTitle")}</h4>
              {detailImages.map((image, idx) => (
                <figure key={idx} className="w-full overflow-hidden rounded-lg">
                  <Image
                    src={image}
                    alt={t("detailImageAlt", {
                      name: productName,
                      index: idx + 1,
                    })}
                    className="h-auto w-full object-contain"
                    loading="lazy"
                    width={350}
                    height={350}
                    sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                    onError={(e) => console.error(t("imageLoadFail"), image, e)}
                  />
                </figure>
              ))}
            </section>
          ) : null}
        </div>

        {/* 그라데이션 오버레이 (접혀있을 때) */}
        {!isExpanded && (
          <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-24 bg-linear-to-t from-white to-transparent" />
        )}
      </div>

      {/* 더보기/접기 버튼 */}
      <div ref={triggerRef}>
        <Button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          className="mt-4 w-full cursor-pointer"
        >
          {isExpanded ? t("showLess") : t("showMore")}
          {isExpanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </Button>
      </div>

      {showFloatingCollapse && (
        <div className="pointer-events-none sticky bottom-6 z-40 h-0">
          <div className="flex -translate-y-full justify-center pb-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleFloatingCollapse}
              className="animate-in fade-in slide-in-from-bottom-4 pointer-events-auto cursor-pointer gap-1 bg-white shadow-lg duration-200"
            >
              <ChevronUp className="h-4 w-4" />
              {t("showLess")}
            </Button>
          </div>
        </div>
      )}
    </article>
  )
}
