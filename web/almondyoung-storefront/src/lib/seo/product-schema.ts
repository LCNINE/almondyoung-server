import type { ShippingFeeDescription } from "@/domains/products/product-details/utils/describe-shipping-fee"
import type { ShippingGroupDelivery } from "@/lib/api/medusa/shipping-group-types"
import type { OfferInventory } from "./product-offer"

const PROPERTY_KEYS = [
  "weight",
  "dimensions",
  "capacity",
  "composition",
  "expirationDate",
  "usage",
] as const

export type ProductSchemaPropertyKey = (typeof PROPERTY_KEYS)[number]

type CategoryNode = {
  name: string
  parent_category?: CategoryNode | null
}

export type ProductSchemaInput = {
  name: string
  url: string
  description?: string
  imageUrl?: string
  offer?: { price: number; currency: string; inventory: OfferInventory }
  rating?: { average: number; count: number } | null
  /** 상품정보 표와 같은 출처인 product.metadata */
  info?: Record<string, unknown> | null
  propertyLabels: Record<ProductSchemaPropertyKey, string>
  categories?: CategoryNode[] | null
  shippingFee?: ShippingFeeDescription
  delivery?: ShippingGroupDelivery | null
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined

  return value.trim() || undefined
}

function pathOf(category: CategoryNode): string[] {
  const names: string[] = []

  for (
    let node: CategoryNode | null | undefined = category;
    node;
    node = node.parent_category
  ) {
    names.unshift(node.name)
  }

  return names
}

function deepestCategoryPath(
  categories: CategoryNode[] | null | undefined
): string | undefined {
  const paths = (categories ?? []).map(pathOf)
  const deepest = paths.sort((a, b) => b.length - a.length)[0]

  return deepest?.length ? deepest.join(" > ") : undefined
}

function shippingRate(
  fee: ShippingFeeDescription | undefined,
  price: number
): number | undefined {
  switch (fee?.kind) {
    case "free":
      return 0
    case "flat":
    case "perQuantity":
      return fee.amount
    case "conditionalFree":
      return price >= fee.threshold ? 0 : fee.amount
    default:
      return undefined
  }
}

export function buildProductSchema(input: ProductSchemaInput) {
  const { info, offer, rating, delivery } = input
  const brand = text(info?.brand)
  const sku = text(info?.productNumber)
  const manufacturer = text(info?.manufacturer)
  const origin = text(info?.origin)
  const material = text(info?.material)
  const category = deepestCategoryPath(input.categories)
  const properties = PROPERTY_KEYS.flatMap((key) => {
    const value = text(info?.[key])

    return value
      ? [{ "@type": "PropertyValue", name: input.propertyLabels[key], value }]
      : []
  })
  const rate = offer ? shippingRate(input.shippingFee, offer.price) : undefined

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    ...(input.imageUrl ? { image: [input.imageUrl] } : {}),
    url: input.url,
    ...(brand ? { brand: { "@type": "Brand", name: brand } } : {}),
    ...(sku ? { sku } : {}),
    ...(manufacturer
      ? { manufacturer: { "@type": "Organization", name: manufacturer } }
      : {}),
    ...(origin ? { countryOfOrigin: { "@type": "Country", name: origin } } : {}),
    ...(material ? { material } : {}),
    ...(category ? { category } : {}),
    ...(properties.length ? { additionalProperty: properties } : {}),
    ...(offer
      ? {
          offers: {
            "@type": "Offer",
            price: offer.price,
            priceCurrency: offer.currency,
            ...offer.inventory,
            url: input.url,
            ...(rate !== undefined
              ? {
                  shippingDetails: {
                    "@type": "OfferShippingDetails",
                    shippingRate: {
                      "@type": "MonetaryAmount",
                      value: rate,
                      currency: offer.currency,
                    },
                    shippingDestination: {
                      "@type": "DefinedRegion",
                      addressCountry: "KR",
                    },
                    ...(delivery
                      ? {
                          deliveryTime: {
                            "@type": "ShippingDeliveryTime",
                            transitTime: {
                              "@type": "QuantitativeValue",
                              minValue: delivery.leadTimeMinDays,
                              maxValue: delivery.leadTimeMaxDays,
                              unitCode: "DAY",
                            },
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(rating && rating.count > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: rating.average,
            reviewCount: rating.count,
          },
        }
      : {}),
  }
}

// 상품명·상품정보 값에 든 "<" 가 script 태그를 닫지 못하게 한다
export function serializeJsonLd(schema: unknown): string {
  return JSON.stringify(schema).replace(/</g, "\\u003c")
}
