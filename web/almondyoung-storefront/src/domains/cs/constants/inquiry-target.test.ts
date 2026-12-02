import { describe, expect, it } from "vitest"
import { inquiryTargetError, inquiryTargetMode } from "./inquiry-target"
import type { InquiryOrder, InquiryTarget } from "../types/inquiry-target"

const order: InquiryOrder = {
  id: "order_1",
  displayId: 10482,
  createdAt: "2026-11-28T00:00:00Z",
  items: [],
}

const picked = (lineItemIds: string[]): InquiryTarget => ({
  kind: "order",
  order,
  lineItemIds,
})

describe("inquiryTargetMode", () => {
  it("배송·주문/결제·교환/반품과 불량/파손은 주문을, 상품정보·재입고는 상품을 고른다", () => {
    expect(inquiryTargetMode("delivery", "status")).toBe("order")
    expect(inquiryTargetMode("order", "refund")).toBe("order")
    expect(inquiryTargetMode("exchange", "etc")).toBe("order")
    expect(inquiryTargetMode("product", "defect")).toBe("order")
    expect(inquiryTargetMode("product", "restock")).toBe("product")
    expect(inquiryTargetMode("product", "etc")).toBeNull()
    expect(inquiryTargetMode("account", "point")).toBeNull()
    expect(inquiryTargetMode("delivery", "")).toBeNull()
  })
})

describe("inquiryTargetError", () => {
  it("주문 문의는 주문이 있어야 한다. 기타만 비워 둘 수 있다", () => {
    expect(inquiryTargetError("order", "cancel", null)).toBe("orderRequired")
    expect(inquiryTargetError("order", "etc", null)).toBeNull()
  })

  it("배송은 주문만, 나머지는 상품까지 골라야 한다", () => {
    expect(inquiryTargetError("delivery", "delay", picked([]))).toBeNull()
    expect(inquiryTargetError("exchange", "exchange_request", picked([]))).toBe("itemRequired")
    expect(inquiryTargetError("order", "etc", picked([]))).toBe("itemRequired")
    expect(inquiryTargetError("product", "defect", picked(["l1"]))).toBeNull()
  })

  it("주문 없음은 결제 오류에서만 고를 수 있다", () => {
    expect(inquiryTargetError("order", "payment_error", { kind: "noOrder" })).toBeNull()
    expect(inquiryTargetError("order", "cancel", { kind: "noOrder" })).toBe("orderRequired")
  })

  it("상품정보·재입고는 상품이 있어야 한다", () => {
    expect(inquiryTargetError("product", "info", null)).toBe("productRequired")
    expect(
      inquiryTargetError("product", "restock", {
        kind: "product",
        product: { pimMasterId: "m1", title: "t", thumbnail: null },
      })
    ).toBeNull()
  })
})
