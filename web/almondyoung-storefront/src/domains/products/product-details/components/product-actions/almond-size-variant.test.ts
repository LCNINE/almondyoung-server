import type { HttpTypes } from "@medusajs/types"
import { describe, expect, it } from "vitest"
import { variantForAlmondSize } from "./almond-size-variant"

const variant = (id: string, value: string) =>
  ({ id, options: [{ value }] }) as unknown as HttpTypes.StoreProductVariant

describe("variantForAlmondSize", () => {
  const variants = [variant("a", "150x300mm"), variant("b", "180x420mm")]

  it("시안 크기와 같은 옵션을 찾는다", () => {
    expect(variantForAlmondSize(variants, "mini", "180x420")?.id).toBe("b")
  })

  it("같은 크기 옵션이 없으면 찾지 않는다", () => {
    expect(variantForAlmondSize(variants, "mini", "600x900")).toBeUndefined()
  })

  it("옵션 목록이 없으면 찾지 않는다", () => {
    expect(variantForAlmondSize(undefined, "mini", "150x300")).toBeUndefined()
  })

  it("고를 수 없는 옵션은 건너뛰고 고를 수 있는 같은 크기를 찾는다", () => {
    const list = [variant("a", "150x300mm"), variant("b", "150x300mm")]

    expect(
      variantForAlmondSize(list, "mini", "150x300", (v) => v.id === "b")?.id
    ).toBe("b")
    expect(
      variantForAlmondSize(list, "mini", "150x300", () => false)
    ).toBeUndefined()
  })
})
