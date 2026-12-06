import { beforeEach, describe, expect, it, vi } from "vitest"

const { fetchCategory, isMember } = vi.hoisted(() => ({
  fetchCategory: vi.fn(),
  isMember: vi.fn(),
}))

vi.mock("@/lib/config/medusa", () => ({
  sdk: { client: { fetch: fetchCategory } },
}))
vi.mock("@/lib/data/membership", () => ({
  getIsMembershipCustomer: isMember,
}))

import { getCategoryByHandle } from "./categories"

describe("getCategoryByHandle 회원전용 조상 판정", () => {
  beforeEach(() => {
    fetchCategory.mockReset()
    isMember.mockReset()
    isMember.mockResolvedValue(false)
  })

  it("비회원에게 회원전용 조부모의 공개 자손을 반환하지 않는다", async () => {
    fetchCategory.mockImplementation(async (_path, { query }) => {
      const grandparent = {
        id: "root",
        handle: "root",
        metadata: { isVisibleToMembersOnly: true },
        parent_category_id: null,
      }
      const parent = {
        id: "middle",
        handle: "middle",
        metadata: { isVisibleToMembersOnly: false },
        parent_category_id: "root",
        ...(query.fields.includes("*parent_category.parent_category")
          ? { parent_category: grandparent }
          : {}),
      }
      const leaf = {
        id: "leaf",
        handle: "leaf",
        metadata: { isVisibleToMembersOnly: false },
        parent_category_id: "middle",
        category_children: [],
        ...(query.fields.includes("*parent_category")
          ? { parent_category: parent }
          : {}),
      }

      return { product_categories: [leaf] }
    })

    await expect(
      getCategoryByHandle(["root", "middle", "leaf"])
    ).resolves.toBeUndefined()
  })

  it("비회원에게 직접 요청한 회원전용 카테고리를 반환하지 않는다", async () => {
    fetchCategory.mockResolvedValue({
      product_categories: [
        {
          id: "private",
          handle: "private",
          metadata: { isVisibleToMembersOnly: true },
          parent_category_id: null,
          category_children: [],
        },
      ],
    })

    await expect(getCategoryByHandle(["private"])).resolves.toBeUndefined()
  })

  it("회원에게 회원전용 조상의 자손과 활성 자식 칩을 반환한다", async () => {
    isMember.mockResolvedValue(true)
    fetchCategory.mockResolvedValue({
      product_categories: [
        {
          id: "leaf",
          handle: "leaf",
          metadata: { isVisibleToMembersOnly: false },
          parent_category_id: "root",
          parent_category: {
            id: "root",
            metadata: { isVisibleToMembersOnly: true },
            parent_category_id: null,
          },
          category_children: [
            { id: "public-child", is_active: true, metadata: null },
            {
              id: "private-child",
              is_active: true,
              metadata: { isVisibleToMembersOnly: true },
            },
            { id: "inactive", is_active: false, metadata: null },
          ],
        },
      ],
    })

    const category = await getCategoryByHandle(["root", "leaf"])

    expect(category?.id).toBe("leaf")
    expect(category?.category_children?.map((child) => child.id)).toEqual([
      "public-child",
      "private-child",
    ])
  })

  it("비회원과 회원에게 metadata가 null인 공개 루트를 반환한다", async () => {
    fetchCategory.mockResolvedValue({
      product_categories: [
        {
          id: "public",
          handle: "public",
          metadata: null,
          parent_category_id: null,
          category_children: [],
        },
      ],
    })

    expect((await getCategoryByHandle(["public"]))?.id).toBe("public")
    isMember.mockResolvedValue(true)
    expect((await getCategoryByHandle(["public"]))?.id).toBe("public")
  })

  it("부모 ID가 응답에서 생략돼도 공개 루트를 반환한다", async () => {
    fetchCategory.mockResolvedValue({
      product_categories: [
        {
          id: "public",
          handle: "public",
          metadata: null,
          category_children: [],
        },
      ],
    })

    expect((await getCategoryByHandle(["public"]))?.id).toBe("public")
  })

  it("공개 조상 체인은 유지하고 기존 자식 필터를 적용한다", async () => {
    fetchCategory.mockImplementation(async (_path, { query }) => ({
      product_categories: [
        {
          id: "leaf",
          handle: "leaf",
          metadata: { isVisibleToMembersOnly: false },
          parent_category_id: "middle",
          parent_category: {
            id: "middle",
            metadata: { isVisibleToMembersOnly: false },
            parent_category_id: "root",
            ...(query.fields.includes("*parent_category.parent_category")
              ? {
                  parent_category: {
                    id: "root",
                    metadata: { isVisibleToMembersOnly: false },
                    parent_category_id: null,
                  },
                }
              : {}),
          },
          category_children: [
            { id: "visible", is_active: true, metadata: {} },
            {
              id: "members-only",
              is_active: true,
              metadata: { isVisibleToMembersOnly: true },
            },
            { id: "inactive", is_active: false, metadata: {} },
          ],
        },
      ],
    }))

    const category = await getCategoryByHandle(["root", "middle", "leaf"])

    expect(category?.category_children?.map((child) => child.id)).toEqual([
      "visible",
    ])
  })
})
