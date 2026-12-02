import type { QuestionCategory } from "@/lib/types/dto/ugc"
import type { InquiryTarget } from "../types/inquiry-target"

export type InquiryTargetMode = "order" | "product" | null

export type InquiryTargetError =
  | "orderRequired"
  | "itemRequired"
  | "productRequired"

const ORDER_CATEGORIES: QuestionCategory[] = ["delivery", "order", "exchange"]

export function inquiryTargetMode(
  category: QuestionCategory | undefined,
  subCategory: string
): InquiryTargetMode {
  if (!category || !subCategory) return null

  if (ORDER_CATEGORIES.includes(category)) return "order"

  if (category !== "product") return null

  if (subCategory === "defect") return "order"

  if (subCategory === "info" || subCategory === "restock") return "product"

  return null
}

// 배송은 주문 단위로 움직이므로 주문만 고르면 된다
export function needsLineItems(category: QuestionCategory | undefined) {
  return category !== "delivery"
}

export function canChooseNoOrder(subCategory: string) {
  return subCategory === "payment_error"
}

export function inquiryTargetError(
  category: QuestionCategory | undefined,
  subCategory: string,
  target: InquiryTarget | null
): InquiryTargetError | null {
  const mode = inquiryTargetMode(category, subCategory)

  if (mode === "product") {
    return target?.kind === "product" ? null : "productRequired"
  }

  if (mode !== "order") return null

  if (target?.kind === "noOrder") {
    return canChooseNoOrder(subCategory) ? null : "orderRequired"
  }

  if (target?.kind !== "order") {
    return subCategory === "etc" ? null : "orderRequired"
  }

  if (needsLineItems(category) && target.lineItemIds.length === 0) {
    return "itemRequired"
  }

  return null
}
