import { listProducts } from "@/lib/api/medusa/products"
import { readAddonLinks, resolveAddonChoices } from "@/lib/utils/addon-lines"
import { isMembershipGroup } from "@/lib/utils/membership-group"
import { Customer } from "@/lib/types/ui/medusa"
import { HttpTypes } from "@medusajs/types"
import type { AlmondTemplateSummary } from "@/lib/types/ui/almond-template"
import ProductActions from "../../../components/product-actions"

export default async function ProductActionsWrapper({
  handle,
  region,
  countryCode,
  customer,
  templates,
}: {
  handle: string
  region: HttpTypes.StoreRegion
  countryCode: string
  customer: Customer | null
  templates: AlmondTemplateSummary[] | null
}) {
  // handle 로 조회해야 `product-{handle}` 캐시 태그가 붙는다 (listProducts 의 toProductHandleTags).
  // id 로 조회하면 방문자별 태그만 남아 /api/revalidate 가 영영 못 깨고, 재고를 고쳐도 이 CTA 는
  // TTL(1시간) 만료까지 품절인 채로 남는다
  const product = await listProducts({
    queryParams: { handle },
    regionId: region.id,
  }).then(({ response }) => response.products[0])

  if (!product) {
    return null
  }

  const links = readAddonLinks(product.metadata)
  const addonProducts = links.length
    ? await listProducts({
        queryParams: {
          handle: links.map((link) => link.masterId),
          limit: links.length,
        },
        regionId: region.id,
      })
        .then(({ response }) => response.products)
        .catch(() => [])
    : []
  const addonChoices = resolveAddonChoices(
    links,
    addonProducts,
    isMembershipGroup(customer?.groups),
    countryCode
  )

  return (
    <ProductActions
      product={product}
      region={region}
      customer={customer}
      templates={templates}
      addonChoices={addonChoices}
    />
  )
}
