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

import { getCategoryByHandle, listCategories } from "./categories"

type Category = {
  id: string
  handle?: string
  metadata?: Record<string, unknown> | null
  parent_category_id?: string | null
  category_children?: Category[]
  is_active?: boolean
}

const root: Category = { id: "root", metadata: null, parent_category_id: null }
const middle: Category = {
  id: "middle",
  metadata: null,
  parent_category_id: "root",
}
const leaf: Category = {
  id: "leaf",
  handle: "leaf",
  metadata: null,
  parent_category_id: "middle",
  category_children: [],
}

function mockCategories(selected: Category, all: Category[]) {
  fetchCategory.mockImplementation(async (_path, { query }) => ({
    product_categories: query.handle ? [selected] : all,
  }))
}

describe("getCategoryByHandle 회원전용 조상 판정", () => {
  beforeEach(() => {
    fetchCategory.mockReset()
    isMember.mockReset()
    isMember.mockResolvedValue(false)
  })

  it("비회원에게 세 단계 위 회원전용 조상의 공개 자손을 반환하지 않는다", async () => {
    const privateRoot = {
      ...root,
      metadata: { isVisibleToMembersOnly: true },
    }
    const fourth = {
      id: "fourth",
      metadata: null,
      parent_category_id: "middle",
    }
    const deepLeaf = { ...leaf, parent_category_id: "fourth" }
    mockCategories(deepLeaf, [privateRoot, middle, fourth, deepLeaf])

    await expect(
      getCategoryByHandle(["root", "middle", "fourth", "leaf"])
    ).resolves.toBeUndefined()
  })

  it("비회원에게 직접 요청한 회원전용 카테고리를 반환하지 않는다", async () => {
    const privateCategory = {
      id: "private",
      handle: "private",
      metadata: { isVisibleToMembersOnly: true },
      parent_category_id: null,
    }
    mockCategories(privateCategory, [privateCategory])

    await expect(getCategoryByHandle(["private"])).resolves.toBeUndefined()
  })

  it("회원에게 회원전용 조상의 자손과 활성 자식 칩을 반환한다", async () => {
    isMember.mockResolvedValue(true)
    mockCategories(
      {
        ...leaf,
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
      []
    )

    const category = await getCategoryByHandle(["root", "middle", "leaf"])

    expect(category?.category_children?.map((child) => child.id)).toEqual([
      "public-child",
      "private-child",
    ])
    expect(fetchCategory).toHaveBeenCalledTimes(1)
  })

  it("비회원과 회원에게 metadata가 null인 공개 루트를 반환한다", async () => {
    mockCategories({ ...root, handle: "root" }, [root])

    expect((await getCategoryByHandle(["root"]))?.id).toBe("root")
    isMember.mockResolvedValue(true)
    expect((await getCategoryByHandle(["root"]))?.id).toBe("root")
  })

  it("부모 ID가 누락된 카테고리와 목록에서 빠진 조상을 숨긴다", async () => {
    mockCategories({ ...root, parent_category_id: undefined }, [
      { ...root, parent_category_id: undefined },
    ])
    await expect(getCategoryByHandle(["root"])).resolves.toBeUndefined()

    mockCategories(leaf, [middle, leaf])
    await expect(getCategoryByHandle(["leaf"])).resolves.toBeUndefined()
  })

  it("조상 순환과 중복 ID를 숨긴다", async () => {
    mockCategories(leaf, [
      { ...root, parent_category_id: "leaf" },
      middle,
      leaf,
    ])
    await expect(getCategoryByHandle(["leaf"])).resolves.toBeUndefined()

    mockCategories(leaf, [root, middle, leaf, { ...middle }])
    await expect(getCategoryByHandle(["leaf"])).resolves.toBeUndefined()
  })

  it("공개 조상 체인을 유지하고 기존 자식 필터를 적용한다", async () => {
    mockCategories(
      {
        ...leaf,
        category_children: [
          { id: "visible", is_active: true, metadata: {} },
          {
            id: "members-only",
            is_active: true,
            metadata: null,
          },
          { id: "inactive", is_active: false, metadata: {} },
        ],
      },
      [
        root,
        middle,
        leaf,
        { id: "visible", parent_category_id: "leaf", metadata: null },
        {
          id: "members-only",
          parent_category_id: "leaf",
          metadata: { isVisibleToMembersOnly: true },
        },
      ]
    )

    const category = await getCategoryByHandle(["root", "middle", "leaf"])

    expect(category?.category_children?.map((child) => child.id)).toEqual([
      "visible",
    ])
  })

  it("메가메뉴 트리도 중첩 metadata 대신 전체 조상 목록으로 거른다", async () => {
    fetchCategory.mockImplementation(async (_path, { query }) => ({
      product_categories: query.include_descendants_tree
        ? [
            {
              ...root,
              category_children: [
                { id: "visible", metadata: null, category_children: [] },
                { id: "private", metadata: null, category_children: [] },
              ],
            },
          ]
        : [
            root,
            { id: "visible", parent_category_id: "root", metadata: null },
            {
              id: "private",
              parent_category_id: "root",
              metadata: { isVisibleToMembersOnly: true },
            },
          ],
    }))

    const categories = await listCategories({ parent_category_id: "null" })

    expect(categories.map((category) => category.id)).toEqual(["root"])
    expect(categories[0].category_children.map((child) => child.id)).toEqual([
      "visible",
    ])
  })
})
