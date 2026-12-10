import {
  templateProductOf,
  templatesOrThrow,
} from "@/domains/almond-template/lib/template-product"
import { orderChoiceOf } from "@/domains/almond-template/lib/order-choice"
import { listProducts } from "@/lib/api/medusa/products"
import { listAlmondTemplates } from "@/lib/api/ugc/almond-templates"
import { AlmondTemplateEditor } from "@/domains/almond-template/components/editor"
import { getTranslations } from "next-intl/server"
import { cookies, headers } from "next/headers"
import { notFound } from "next/navigation"
import { TemplateViewTracker } from "@/components/analytics/template-view-tracker"

const PRODUCT_FIELDS = "*variants.calculated_price,*variants.options"

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{
    product?: string
    variant?: string
    size?: string
    template?: string
    saved?: string
    resume?: string
  }>
}

export async function generateMetadata() {
  const t = await getTranslations("header.utility")

  return { title: `${t("almondTemplate")} 편집` }
}

export default async function EditAlmondTemplatePage({
  params,
  searchParams,
}: Props) {
  const { countryCode } = await params
  const {
    product = "",
    variant = "",
    size = "",
    template = "",
    saved = "",
    resume = "",
  } = await searchParams
  if (!product) notFound()
  const listed = await listAlmondTemplates().catch(() => null)
  const templates = templatesOrThrow(product, listed)
  const templateProduct = templateProductOf(product, templates)
  if (!templateProduct) notFound()
  const jar = await cookies()
  const signedIn = Boolean(
    jar.get("accessToken")?.value || jar.get("refreshToken")?.value
  )
  const choice = variant
    ? await listProducts({
        countryCode,
        queryParams: { handle: product, fields: PRODUCT_FIELDS },
      })
        .then(({ response }) => orderChoiceOf(response.products[0], variant))
        .catch(() => undefined)
    : undefined
  const viewed = templates.find((item) => item.id === template)

  return (
    <>
      {viewed && <TemplateViewTracker id={viewed.id} name={viewed.title} />}
      <AlmondTemplateEditor
        productId={product}
        templateProduct={templateProduct}
        variantId={variant}
        size={size}
        templateId={template}
        savedId={saved}
        mode="customer"
        resume={resume === "1"}
        signedIn={signedIn}
        choice={choice}
        phoneHint={/Mobi/i.test((await headers()).get("user-agent") ?? "")}
      />
    </>
  )
}
