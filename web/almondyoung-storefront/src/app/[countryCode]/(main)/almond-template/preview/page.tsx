import type { Metadata } from "next"
import { notFound, redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import {
  adminOriginOf,
  isTemplateId,
} from "@/domains/almond-template/lib/publish-preview"
import {
  PublishPreviewDescription,
  PublishPreviewProvider,
  PublishPreviewSummary,
} from "@/domains/almond-template/components/publish-preview"
import { ImageGallery } from "@/domains/products/product-details/components/image-gallery"
import { PaperCompare } from "@/domains/products/product-details/components/paper-preview/paper-compare"
import {
  detailTemplateOf,
  paperTemplateOf,
} from "@/domains/products/product-details/components/paper-preview/paper"
import { PrintDetail } from "@/domains/products/product-details/components/paper-preview/print-detail"
import {
  hasPrintInfo,
  PrintInfo,
} from "@/domains/products/product-details/components/paper-preview/print-info"
import { DraftDesignProvider } from "@/domains/products/product-details/components/paper-preview/template-design-source"
import { ApiAuthError, HttpApiError } from "@/lib/api/api-error"
import {
  getAdminAlmondTemplate,
  getAdminAlmondTemplateThumbnail,
} from "@/lib/api/ugc/almond-templates"
import { NOINDEX } from "@lib/seo"

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ template?: string }>
}

export const metadata: Metadata = { robots: NOINDEX }

// 게시 화면이 새 창으로 여는 상품 상세 미리보기. 디자이너 모드와 같은 권한으로만 열린다
export default async function AlmondTemplatePreviewPage({
  params,
  searchParams,
}: Props) {
  const { countryCode } = await params
  const { template: templateId = "" } = await searchParams
  if (!isTemplateId(templateId)) notFound()

  const template = await getAdminAlmondTemplate(templateId).catch((error) => {
    if (error instanceof ApiAuthError) {
      const back = `/${countryCode}/almond-template/preview?${new URLSearchParams({ template: templateId })}`
      redirect(`/${countryCode}/login?redirect_to=${encodeURIComponent(back)}`)
    }
    if (
      error instanceof HttpApiError &&
      (error.status === 403 || error.status === 404)
    )
      notFound()
    throw error
  })

  const t = await getTranslations("productDetail.publishPreview")
  const svg = await getAdminAlmondTemplateThumbnail(template.id).catch(
    () => null
  )
  const thumbnail = svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    : undefined
  const paperTemplate = paperTemplateOf(template.productId, [template])
  const detailTemplate = detailTemplateOf(template.productId, [template])
  const adminOrigin = adminOriginOf({
    NEXT_PUBLIC_ADMIN_ORIGIN: process.env.NEXT_PUBLIC_ADMIN_ORIGIN,
    NEXT_PUBLIC_BACKEND_DOMAIN: process.env.NEXT_PUBLIC_BACKEND_DOMAIN,
  })

  return (
    <PublishPreviewProvider adminOrigin={adminOrigin}>
      <DraftDesignProvider templateId={template.id} design={template.design}>
        <p className="bg-secondary text-foreground px-4 py-3 text-center text-sm font-semibold">
          {t("banner")}
        </p>
        <div className="min-h-screen bg-white pt-6">
          <div className="mx-auto max-w-[1280px] px-[15px] xl:px-[32px]">
            <div className="py-2 xl:flex xl:items-start xl:gap-4">
              <main className="w-full min-w-0 flex-1 pb-24 xl:pb-0">
                <ImageGallery
                  product={{
                    id: template.id,
                    title: template.title,
                    images: null,
                    thumbnail: thumbnail ?? null,
                    variants: null,
                    metadata: null,
                  }}
                  paper={
                    paperTemplate && {
                      templateId: paperTemplate.id,
                      shape: paperTemplate.shape,
                      fallbackVariant: "uncoated",
                    }
                  }
                />

                <div className="xl:hidden">
                  <PublishPreviewSummary
                    title={template.title}
                    isPrimaryHeading
                  />
                </div>

                {paperTemplate && hasPrintInfo(paperTemplate.shape) ? (
                  <PrintInfo
                    shape={paperTemplate.shape}
                    size={template.size}
                    thumbnail={thumbnail}
                  />
                ) : (
                  paperTemplate &&
                  paperTemplate.shape !== "window" && (
                    <PaperCompare shape={paperTemplate.shape} />
                  )
                )}

                {detailTemplate ? (
                  <PrintDetail
                    shape={detailTemplate.shape}
                    size={template.size}
                    thumbnail={thumbnail}
                    name={template.title}
                    templateId={template.id}
                    addendum={
                      <PublishPreviewDescription name={template.title} />
                    }
                  />
                ) : (
                  <PublishPreviewDescription name={template.title} />
                )}
              </main>

              <aside className="hidden xl:block xl:w-full xl:max-w-[480px] xl:min-w-[383px]">
                <PublishPreviewSummary title={template.title} />
              </aside>
            </div>
          </div>
        </div>
      </DraftDesignProvider>
    </PublishPreviewProvider>
  )
}
