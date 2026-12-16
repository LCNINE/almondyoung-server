import { describe, expect, it } from "vitest"
import { buildProductSchema, serializeJsonLd } from "./product-schema"

const propertyLabels = {
  weight: "상품 무게",
  dimensions: "상품 규격",
  capacity: "용량",
  composition: "구성",
  expirationDate: "유효일자",
  usage: "사용방법",
}

const base = {
  name: "엠보 네일스티커",
  url: "https://example.com/kr/products/abc",
  propertyLabels,
  offer: {
    price: 2000,
    currency: "KRW",
    inventory: { availability: "https://schema.org/InStock" as const },
  },
}

describe("buildProductSchema", () => {
  it("상품정보가 비어 있으면 그 속성을 내보내지 않는다", () => {
    const schema = buildProductSchema({
      ...base,
      info: { brand: "  ", productNumber: "", origin: null },
    })

    expect(schema).not.toHaveProperty("brand")
    expect(schema).not.toHaveProperty("sku")
    expect(schema).not.toHaveProperty("countryOfOrigin")
    expect(schema).not.toHaveProperty("additionalProperty")
    expect(schema).not.toHaveProperty("aggregateRating")
    expect(schema.offers).not.toHaveProperty("shippingDetails")
  })

  it("채워진 상품정보를 schema.org 속성으로 싣는다", () => {
    const schema = buildProductSchema({
      ...base,
      info: {
        brand: "백억언니",
        productNumber: "YL-1045",
        manufacturer: "제조사A",
        origin: "일본",
        material: "PVC",
        capacity: "1매",
        composition: "1EA",
        usage: "떼어서 붙인다",
      },
      categories: [
        { name: "네일" },
        { name: "스티커", parent_category: { name: "네일" } },
      ],
      rating: { average: 4.5, count: 12 },
    })

    expect(schema).toMatchObject({
      brand: { "@type": "Brand", name: "백억언니" },
      sku: "YL-1045",
      manufacturer: { "@type": "Organization", name: "제조사A" },
      countryOfOrigin: { "@type": "Country", name: "일본" },
      material: "PVC",
      category: "네일 > 스티커",
      additionalProperty: [
        { "@type": "PropertyValue", name: "용량", value: "1매" },
        { "@type": "PropertyValue", name: "구성", value: "1EA" },
        { "@type": "PropertyValue", name: "사용방법", value: "떼어서 붙인다" },
      ],
      aggregateRating: { ratingValue: 4.5, reviewCount: 12 },
    })
  })

  it("조건부 무료배송은 상품가가 기준을 넘을 때만 0원으로 싣는다", () => {
    const shippingFee = {
      kind: "conditionalFree",
      amount: 3000,
      threshold: 50000,
    } as const
    const delivery = {
      method: "택배",
      area: "전국",
      leadTimeMinDays: 2,
      leadTimeMaxDays: 3,
    }

    const below = buildProductSchema({ ...base, shippingFee, delivery })
    const above = buildProductSchema({
      ...base,
      offer: { ...base.offer, price: 50000 },
      shippingFee,
    })

    expect(below.offers?.shippingDetails).toMatchObject({
      shippingRate: { value: 3000, currency: "KRW" },
      deliveryTime: { transitTime: { minValue: 2, maxValue: 3 } },
    })
    expect(above.offers?.shippingDetails?.shippingRate.value).toBe(0)
    expect(above.offers?.shippingDetails).not.toHaveProperty("deliveryTime")
  })
})

describe("serializeJsonLd", () => {
  it("script 태그를 닫는 문자열을 무력화한다", () => {
    const out = serializeJsonLd({ name: "</script><script>alert(1)" })

    expect(out).not.toContain("<")
    expect(JSON.parse(out).name).toBe("</script><script>alert(1)")
  })
})
