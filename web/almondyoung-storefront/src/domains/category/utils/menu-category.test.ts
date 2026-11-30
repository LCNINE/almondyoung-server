import type { StoreProductCategoryTree } from "@/lib/types/medusa-category"
import { describe, expect, it } from "vitest"
import { toMenuCategories } from "./menu-category"

const node = (
  id: string,
  children: StoreProductCategoryTree[] = [],
  metadata: Record<string, unknown> | null = null
) =>
  ({
    id,
    name: `이름-${id}`,
    handle: `h-${id}`,
    description: "설명",
    mpath: "a.b",
    metadata,
    category_children: children,
  }) as unknown as StoreProductCategoryTree

describe("toMenuCategories", () => {
  it("대·중·소분류까지 메뉴에 필요한 값만 남긴다", () => {
    const tree = node("1", [node("2", [node("3", [node("4")])])], {
      thumbnail: "img-1",
    })

    expect(toMenuCategories([tree])).toEqual([
      {
        id: "1",
        name: "이름-1",
        handle: "h-1",
        thumbnail: "img-1",
        category_children: [
          {
            id: "2",
            name: "이름-2",
            handle: "h-2",
            thumbnail: null,
            category_children: [
              {
                id: "3",
                name: "이름-3",
                handle: "h-3",
                thumbnail: null,
                category_children: [],
              },
            ],
          },
        ],
      },
    ])
  })
})
