import { beforeEach, describe, expect, it, vi } from "vitest"

const { fetchItems } = vi.hoisted(() => ({ fetchItems: vi.fn() }))

vi.mock("@/lib/config/medusa", () => ({
  sdk: { client: { fetch: fetchItems } },
}))
vi.mock("@/lib/config/site", () => ({
  siteConfig: { domainName: "example.test" },
}))
vi.mock("@/lib/api/ugc/shop-listings", () => ({
  listPublicShopListings: async () => [],
}))
vi.mock("@/lib/beautytop/opening-areas", () => ({
  listOpeningAreas: () => [],
  openingPath: () => "",
}))

import sitemap from "./sitemap"

describe("sitemap 카테고리 공개 범위", () => {
  beforeEach(() => fetchItems.mockReset())

  it("자기 자신이나 부모가 회원전용인 카테고리 URL을 제외한다", async () => {
    fetchItems.mockImplementation(async (path, options) => {
      if (path === "/store/products") return { products: [], count: 0 }

      const fields: string = options?.query?.fields ?? ""
      const metadataSelected = fields.includes("metadata")
      const parentSelected = fields.includes("*parent_category")
      const grandparentSelected = fields.includes(
        "*parent_category.parent_category"
      )
      const privateRoot = {
        id: "private",
        handle: "private",
        parent_category_id: null,
        ...(metadataSelected
          ? { metadata: { isVisibleToMembersOnly: true } }
          : {}),
      }
      const middle = {
        id: "middle",
        handle: "middle",
        parent_category_id: "private",
        ...(metadataSelected
          ? { metadata: { isVisibleToMembersOnly: false } }
          : {}),
        ...(grandparentSelected ? { parent_category: privateRoot } : {}),
      }

      return {
        product_categories: [
          {
            id: "public",
            handle: "public",
            parent_category_id: null,
            ...(metadataSelected
              ? { metadata: { isVisibleToMembersOnly: false } }
              : {}),
          },
          privateRoot,
          middle,
          {
            id: "child",
            handle: "child",
            parent_category_id: "middle",
            ...(metadataSelected
              ? { metadata: { isVisibleToMembersOnly: false } }
              : {}),
            ...(parentSelected ? { parent_category: middle } : {}),
          },
        ],
      }
    })

    const categoryUrls = (await sitemap())
      .map((item) => item.url)
      .filter((url) => url.includes("/category/"))

    expect(categoryUrls).toEqual(["https://example.test/kr/category/public"])
  })

  it("부모 ID가 생략되면 공개 여부를 확정할 수 없어 URL을 숨긴다", async () => {
    fetchItems.mockImplementation(async (path) =>
      path === "/store/products"
        ? { products: [], count: 0 }
        : {
            product_categories: [
              { id: "public", handle: "public", metadata: null },
            ],
          }
    )

    const categoryUrls = (await sitemap())
      .map((item) => item.url)
      .filter((url) => url.includes("/category/"))

    expect(categoryUrls).toEqual([])
  })

  it("세 단계 위의 회원전용 조상과 누락된 조상의 URL을 숨긴다", async () => {
    fetchItems.mockImplementation(async (path) =>
      path === "/store/products"
        ? { products: [], count: 0 }
        : {
            product_categories: [
              {
                id: "public",
                handle: "public",
                metadata: null,
                parent_category_id: null,
              },
              {
                id: "private",
                handle: "private",
                metadata: { isVisibleToMembersOnly: true },
                parent_category_id: null,
              },
              {
                id: "middle",
                handle: "middle",
                metadata: null,
                parent_category_id: "private",
              },
              {
                id: "third",
                handle: "third",
                metadata: null,
                parent_category_id: "middle",
              },
              {
                id: "deep",
                handle: "deep",
                metadata: null,
                parent_category_id: "third",
              },
              {
                id: "orphan",
                handle: "orphan",
                metadata: null,
                parent_category_id: "missing",
              },
            ],
          }
    )

    const categoryUrls = (await sitemap())
      .map((item) => item.url)
      .filter((url) => url.includes("/category/"))

    expect(categoryUrls).toEqual(["https://example.test/kr/category/public"])
  })

  it("회원전용 카테고리를 제외해도 상품과 정적 URL을 유지한다", async () => {
    fetchItems.mockImplementation(async (path) =>
      path === "/store/products"
        ? {
            products: [
              { handle: "item", updated_at: "2026-10-01T00:00:00.000Z" },
            ],
            count: 1,
          }
        : {
            product_categories: [
              {
                id: "private",
                handle: "private",
                metadata: { isVisibleToMembersOnly: true },
                parent_category_id: null,
              },
            ],
          }
    )

    const entries = await sitemap()
    const urls = entries.map((entry) => entry.url)

    expect(urls.filter((url) => url.includes("/category/"))).toEqual([])
    expect(urls).toContain("https://example.test/kr")
    expect(urls).toContain("https://example.test/kr/products/item")
    expect(
      entries.find((entry) => entry.url.endsWith("/products/item"))
        ?.lastModified
    ).toEqual(new Date("2026-10-01T00:00:00.000Z"))
  })

  it("공개 카테고리 URL을 중복 없이 유지하고 갱신 시각을 사용한다", async () => {
    fetchItems.mockImplementation(async (path) =>
      path === "/store/products"
        ? { products: [], count: 0 }
        : {
            product_categories: [
              {
                id: "first",
                handle: "public",
                updated_at: "2026-10-01T00:00:00.000Z",
                metadata: null,
                parent_category_id: null,
              },
              {
                id: "second",
                handle: "public",
                updated_at: "2026-10-02T00:00:00.000Z",
                metadata: null,
                parent_category_id: null,
              },
            ],
          }
    )

    const categoryEntries = (await sitemap()).filter((entry) =>
      entry.url.includes("/category/")
    )

    expect(categoryEntries).toHaveLength(1)
    expect(categoryEntries[0].url).toBe(
      "https://example.test/kr/category/public"
    )
    expect(categoryEntries[0].lastModified).toEqual(
      new Date("2026-10-02T00:00:00.000Z")
    )
  })
})
