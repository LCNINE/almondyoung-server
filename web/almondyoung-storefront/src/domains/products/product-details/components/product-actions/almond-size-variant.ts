import type { HttpTypes } from "@medusajs/types"
import {
  sizeFromOption,
  type PrintKind,
} from "@/domains/almond-template/lib/catalog"

// 시안 크기와 같은 크기를 옵션 이름에 가진 첫 옵션을 찾는다. 없으면 고객이 직접 고르게 둔다
export function variantForAlmondSize(
  variants: HttpTypes.StoreProductVariant[] | null | undefined,
  kind: PrintKind,
  size: string,
  selectable: (variant: HttpTypes.StoreProductVariant) => boolean = () => true
) {
  return variants?.find((variant) => {
    const label = variant.options?.map((option) => option.value).join(" ")
    const found = sizeFromOption(kind, label ?? "")

    return found?.join("x") === size && selectable(variant)
  })
}
