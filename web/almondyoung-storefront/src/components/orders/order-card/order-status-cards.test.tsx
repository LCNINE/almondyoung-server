// @vitest-environment jsdom

import { act, type ComponentProps, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HttpTypes } from "@medusajs/types"
import type { CustomerReturn } from "@/lib/types/ui/returns"
import type { StoreOrderActionsResponse } from "@/lib/api/orders/store-orders"
import mypage from "@/i18n/messages/ko/mypage.json"
import OrderActions from "./order-actions"
import OrderSummaryCard from "./order-summary-card"
import OrderDetailsStatusCards from "@/domains/order/details/components/order-details-status-cards"
import { OrderDetailsDesktop } from "@/domains/order/details/components/order-details-desktop"
import { OrderDetailsMobile } from "@/domains/order/details/components/order-details-mobile"

const { cancelOrder, capture, requestRefund, refresh, media } = vi.hoisted(
  () => ({
    cancelOrder: vi.fn(),
    capture: vi.fn(),
    requestRefund: vi.fn(),
    refresh: vi.fn(),
    media: {
      matches: true,
      listener: undefined as
        | undefined
        | ((event: { matches: boolean }) => void),
    },
  })
)

vi.mock("server-only", () => ({}))
vi.mock("@/lib/api/orders/store-orders", () => ({
  cancelOrderByMedusaId: cancelOrder,
}))
vi.mock("@/lib/api/medusa/orders", () => ({ captureOrderPayment: capture }))
vi.mock("@/domains/order/details/refund-request-action", () => ({
  requestRefundAction: requestRefund,
}))
vi.mock("@/hooks/api/use-add-to-cart", () => ({
  useAddToCart: () => ({ addToCart: vi.fn(), isLoading: false }),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}))
vi.mock("@lib/api/library/library-api", () => ({
  downloadOwnership: vi.fn(),
  exerciseOwnership: vi.fn(),
}))
vi.mock("@/lib/api/ugc/almond-designs", () => ({ getAlmondDesign: vi.fn() }))
vi.mock("@/lib/api/medusa/returns", () => ({ cancelReturn: vi.fn() }))
vi.mock("@/lib/api/print/print-file-rejections", () => ({ reuploadPrintFile: vi.fn() }))
vi.mock("@/lib/api/print/customer-print-file", () => ({
  presignCustomerPrintFile: vi.fn(),
  confirmCustomerPrintFile: vi.fn(),
}))
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const order = {
  id: "order-3065",
  created_at: "2026-10-20T00:00:00Z",
  payment_status: "captured",
  fulfillment_status: "not_fulfilled",
  metadata: { bank_transfer_status: "confirmed" },
  items: [
    { id: "a", title: "반품 상품", quantity: 1, unit_price: 1000, total: 1000 },
    { id: "b", title: "준비 상품", quantity: 1, unit_price: 2000, total: 2000 },
    {
      id: "c",
      title: "두 번째 준비 상품",
      quantity: 1,
      unit_price: 3000,
      total: 3000,
    },
  ],
} as unknown as HttpTypes.StoreOrder
const ret: CustomerReturn = {
  returnId: "r1",
  kind: "return",
  stage: "requested",
  requestedAt: "2026-10-20T00:00:00Z",
  reason: "CHANGE_OF_MIND",
  feeBearer: "customer",
  items: [{ itemId: "a", quantity: 1 }],
  canCancel: true,
  refund: null,
}
const coreActions: StoreOrderActionsResponse = {
  orderId: "core-3065",
  channelOrderId: "order-3065",
  availableActions: ["cancel"],
  orderStatus: "confirmed",
  fulfillmentStatus: "not_created",
  paymentStatus: "paid",
  refundStatus: "none",
  claimStatus: "none",
}
let container: HTMLDivElement
let root: Root

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider
        locale="ko"
        messages={{ mypage }}
        timeZone="Asia/Seoul"
      >
        {node}
      </NextIntlClientProvider>
    )
  })
}

async function click(label: string, parent: ParentNode = document) {
  const button = Array.from(parent.querySelectorAll("button")).find(
    (button) => button.textContent === label
  )

  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

function details(
  props: Partial<ComponentProps<typeof OrderDetailsStatusCards>> = {}
) {
  return (
    <OrderDetailsStatusCards
      order={order}
      status="결제 완료"
      coreActions={coreActions}
      returns={[]}
      intentId="intent-3065"
      digitalOwnerships={[]}
      {...props}
    />
  )
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  cancelOrder.mockResolvedValue({ success: true })
  capture.mockResolvedValue({ success: true })
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: media.matches,
    addEventListener: (_: string, listener: typeof media.listener) => {
      media.listener = listener
    },
    removeEventListener: () => {},
  }))
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("status cards and order actions", () => {
  it.each([OrderDetailsDesktop, OrderDetailsMobile])(
    "주문 반품 내역에서 기본 옵션값과 품번을 숨긴다",
    async (Details) => {
      const orderWithDefaultOption = {
        ...order,
        items: (order.items ?? []).map((item) =>
          item.id === "a"
            ? {
                ...item,
                variant: {
                  title: "SKU-DEFAULT",
                  options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
                },
              }
            : item
        ),
      } as HttpTypes.StoreOrder

      await render(
        <Details order={orderWithDefaultOption} countryCode="kr" returns={[ret]} />
      )

      const returnsSection = Array.from(container.querySelectorAll("section")).find(
        (section) => section.getAttribute("aria-label") === mypage.order.returns.title
      )
      const returnItem = returnsSection?.querySelector("li")?.textContent

      expect(returnItem).toContain("반품 상품")
      expect(returnItem).not.toContain("기본 옵션값")
      expect(returnItem).not.toContain("SKU-DEFAULT")
    }
  )

  it.each([OrderDetailsDesktop, OrderDetailsMobile])(
    "주문 반품 내역은 옵션 이름과 값을 표시한다",
    async (Details) => {
      const orderWithOptions = {
        ...order,
        items: (order.items ?? []).map((item) =>
          item.id === "a"
            ? {
                ...item,
                variant: {
                  title: "SKU-001",
                  options: [{ option: { title: "굵기" }, value: "0.20" }],
                },
              }
            : item
        ),
      } as HttpTypes.StoreOrder

      await render(
        <Details order={orderWithOptions} countryCode="kr" returns={[ret]} />
      )

      const returnsSection = Array.from(
        container.querySelectorAll("section")
      ).find(
        (section) =>
          section.getAttribute("aria-label") === mypage.order.returns.title
      )
      expect(returnsSection?.querySelector("li")?.textContent).toContain(
        "반품 상품 - 굵기: 0.20"
      )
    }
  )

  it("목록에서도 인쇄 제작 중 취소 불가 사유를 보여 준다", async () => {
    await render(
      <OrderActions
        orderId="order-3065"
        paymentStatus="captured"
        productName="인쇄물"
        coreActions={{
          ...coreActions,
          availableActions: ["receipt"],
          cancelUnavailableReason: "print_in_production",
        }}
      />
    )

    expect(container.textContent).toContain(
      mypage.order.actions.cancelUnavailable.print_in_production
    )
  })

  it.each([OrderDetailsDesktop, OrderDetailsMobile])(
    "제작 중 주문은 %s 상세에서 제작 표시와 취소 불가 사유를 보여 준다",
    async (Details) => {
      await render(
        <Details
          order={order}
          countryCode="kr"
          coreActions={{
            ...coreActions,
            fulfillmentStatus: "preparing",
            printInProduction: true,
            availableActions: ["receipt"],
            cancelUnavailableReason: "print_in_production",
          }}
          returns={[]}
          intentId="intent-3065"
        />
      )

      expect(container.textContent).toContain(mypage.order.status.inProduction)
      expect(container.textContent).toContain(
        mypage.order.actions.cancelUnavailable.print_in_production
      )
      expect(
        Array.from(container.querySelectorAll("button")).some(
          (button) => button.textContent === "주문 취소" && !button.disabled
        )
      ).toBe(false)
    }
  )

  it.each([OrderDetailsDesktop, OrderDetailsMobile])(
    "renders status cards before other details in %s",
    async (Details) => {
      await render(
        <Details
          order={order}
          countryCode="kr"
          coreActions={coreActions}
          returns={[]}
          intentId="intent-3065"
        />
      )
      const cards = container.querySelector("ul")!
      const heading = Array.from(container.querySelectorAll("h2, h3")).find(
        (node) => node.textContent === mypage.order.labels.paymentInfo
      )!

      expect(cards.querySelectorAll(":scope > li")).toHaveLength(1)
      expect(heading).toBeDefined()
      expect(
        cards.compareDocumentPosition(heading) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      await click("주문 취소", cards)
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    }
  )

  it("인쇄 줄에 진행 단계와 송장을 보여 주고 값이 없는 줄엔 아무것도 없다", async () => {
    await render(
      details({
        printProgress: [
          {
            salesOrderLineId: "line-b",
            channelOrderItemId: "b",
            status: "shipped",
            trackingNumber: "123456789012",
          },
          {
            salesOrderLineId: "line-c",
            channelOrderItemId: "c",
            status: "in_production",
          },
        ],
      })
    )
    const text = container.textContent ?? ""

    expect(text).toContain(mypage.order.printProgress.shipped)
    expect(text).toContain("송장번호 123456789012")
    expect(text).toContain(mypage.order.printProgress.inProduction)
    expect(text).not.toContain(mypage.order.printProgress.received)
    expect(text).not.toContain(mypage.order.printProgress.delivered)
  })

  it("파일 문제로 멈춘 인쇄 줄은 진행 단계 대신 다시 올리기만 보여 준다", async () => {
    await render(
      details({
        printFileRejections: [
          {
            salesOrderLineId: "line-b",
            channelOrderId: "order-3065",
            channelOrderItemId: "b",
            productName: "준비 상품",
            rejectedAt: "2026-12-09T00:00:00Z",
            jobstat: null,
            acceptedExtensions: ["pdf"],
          },
        ],
        printProgress: [
          {
            salesOrderLineId: "line-b",
            channelOrderItemId: "b",
            status: "received",
          },
        ],
      })
    )
    const text = container.textContent ?? ""

    expect(text).toContain(mypage.order.printFileReupload.button)
    expect(text).not.toContain(mypage.order.printProgress.received)
  })

  it("groups returned items apart and never offers cancel on an order with returns", async () => {
    await render(details({ returns: [ret] }))
    const cards = container.querySelectorAll("ul > li")

    expect(cards).toHaveLength(2)
    expect(cards[0].textContent).toContain("반품 상세 보기")
    expect(cards[1].textContent).toContain("두 번째 준비 상품")
    expect(cards[1].querySelector("h3")?.textContent).toBe("결제 완료")
    expect(container.textContent).not.toContain("주문 취소")
  })

  it("opens one refund dialog from the order group", async () => {
    await render(details())
    const cards = container.querySelectorAll("ul > li")

    expect(cards).toHaveLength(1)
    await click("주문 취소", cards[0])

    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      mypage.order.refundRequest.title
    )
    expect(cancelOrder).not.toHaveBeenCalled()
  })

  it("list cancellation links directly to the refund dialog and stays inside its card", async () => {
    await render(
      <OrderActions
        orderId="order-3065"
        paymentStatus="captured"
        productName="준비 상품"
        availableActions={["cancel"]}
        bankTransferStatus="confirmed"
      >
        {(actions) => (
          <OrderSummaryCard
            orderId="order-3065"
            orderDate="10/20"
            status="결제 완료"
            items={[
              { id: "b", title: "준비 상품", price: "2,000원", thumbnail: "" },
            ]}
          >
            {actions}
          </OrderSummaryCard>
        )}
      </OrderActions>
    )
    const links = container.querySelectorAll(
      'a[href="/mypage/order/details?orderId=order-3065&refund=1"]'
    )

    expect(links).toHaveLength(2)
    expect(Array.from(links).every((link) => link.closest("li"))).toBe(true)
    expect(links[0].textContent).toBe("주문 취소")
  })

  it("모바일 더보기는 주문 상태 줄 오른쪽 끝에 두고 버튼 줄엔 주요 버튼 둘만 둔다", async () => {
    await render(
      <OrderActions
        orderId="order-3065"
        paymentStatus="captured"
        productName="준비 상품"
        availableActions={["track", "return", "exchange"]}
        trackingHref="/mypage/order/track?orderId=order-3065"
      >
        {(actions, statusMenu) => (
          <OrderSummaryCard
            orderId="order-3065"
            orderDate="10/20"
            status="배송 완료"
            items={[{ id: "b", title: "준비 상품", price: "2,000원", thumbnail: "" }]}
            statusMenu={statusMenu}
          >
            {actions}
          </OrderSummaryCard>
        )}
      </OrderActions>
    )
    const more = container.querySelector('button[aria-label="더보기"]')!
    const mobileRow = Array.from(container.querySelectorAll("div.md\\:hidden")).find(
      (row) => row.classList.contains("gap-2")
    )!

    expect(more.closest("div.mb-3")?.querySelector("h3")?.textContent).toBe("배송 완료")
    expect(mobileRow.querySelector('button[aria-label="더보기"]')).toBeNull()
    expect(Array.from(mobileRow.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "배송 조회",
      "반품 신청",
    ])
  })

  it("선택 옵션 줄은 본품 아래에 표시를 달고 리뷰 버튼은 본품 것만 둔다", async () => {
    await render(
      <OrderSummaryCard
        orderId="order-3065"
        orderDate="10/20"
        status="배송 완료"
        items={[
          { id: "m", title: "본품", price: "1원", thumbnail: "", reviewHref: "/review/m", addonGroup: "g1" },
          { id: "x", title: "추가", price: "1원", thumbnail: "", addonOf: "g1" },
        ]}
      />
    )

    expect(container.textContent).toContain(`${mypage.order.list.addonBadge}추가`)
    expect(
      Array.from(container.querySelectorAll("a")).filter(
        (a) => a.textContent === mypage.order.actions.writeReview
      )
    ).toHaveLength(1)
  })

  it("장바구니 담기는 본품 줄에만 둔다", async () => {
    await render(
      <OrderSummaryCard
        orderId="order-3066"
        orderDate="10/20"
        status="배송 완료"
        items={[
          { id: "m", title: "본품", price: "1원", thumbnail: "", variantId: "v-main", addonGroup: "g1" },
          { id: "x", title: "추가", price: "1원", thumbnail: "", variantId: "v-addon", addonOf: "g1" },
        ]}
      />
    )

    expect(
      Array.from(container.querySelectorAll("button")).filter(
        (b) => b.textContent === mypage.order.actions.addToCart
      )
    ).toHaveLength(1)
  })

  it("auto-opens only the active responsive layout's dialog", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(min-width: 1024px)",
    })) as unknown as typeof window.matchMedia

    await render(
      <>
        {details({
          autoOpenRefund: true,
          autoOpenRefundMedia: "(min-width: 1024px)",
        })}
        {details({
          autoOpenRefund: true,
          autoOpenRefundMedia: "(max-width: 1023px)",
        })}
      </>
    )

    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await click(
      mypage.order.refundRequest.cancel,
      document.querySelector('[role="dialog"]')!
    )
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it.each([
    { refundRequestStatus: "REQUESTED" },
    { refundRequestStatus: "APPROVED" },
    { intentId: undefined },
    { coreActions: { ...coreActions, availableActions: [] } },
    {
      digitalOwnerships: [{ exercisedAt: "2026-10-20" }] as ComponentProps<
        typeof OrderDetailsStatusCards
      >["digitalOwnerships"],
    },
  ])("does not auto-open an unavailable refund: %j", async (props) => {
    await render(details({ ...props, autoOpenRefund: true }))

    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it("fully returned orders show one return link and no empty order card or cancel action", async () => {
    await render(
      details({
        returns: [
          {
            ...ret,
            stage: "refunded",
            items: order.items!.map((item) => ({
              itemId: item.id,
              quantity: 1,
            })),
          },
        ],
        autoOpenRefund: true,
      })
    )

    expect(container.querySelectorAll("ul > li")).toHaveLength(1)
    expect(
      container.querySelectorAll(
        'a[href="/mypage/order/returns/r1?orderId=order-3065"]'
      )
    ).toHaveLength(1)
    expect(container.textContent).not.toContain("주문 취소")
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it("card cancellation retains the print partial-cancel retry", async () => {
    cancelOrder.mockResolvedValueOnce({
      success: false,
      code: "PRINT_PARTIAL_CANCEL_AVAILABLE",
    })
    await render(details({ order: { ...order, metadata: {} } }))
    await click("주문 취소")
    await click("취소 확인", document.querySelector('[role="dialog"]')!)
    await click(mypage.order.actions.printPartialCancel.confirm)

    expect(cancelOrder).toHaveBeenNthCalledWith(1, "order-3065", {
      reasonCode: "CHANGE_OF_MIND",
      reasonDetail: undefined,
    })
    expect(cancelOrder).toHaveBeenNthCalledWith(2, "order-3065", {
      reasonCode: "CHANGE_OF_MIND",
      reasonDetail: undefined,
      excludePrint: true,
    })
  })

  it("purchase confirmation still submits after confirmation", async () => {
    await render(
      details({
        order: { ...order, metadata: {}, payment_status: "authorized" },
      })
    )
    await click("구매확정")
    await click("구매확정", document.querySelector('[role="dialog"]')!)

    expect(capture).toHaveBeenCalledWith("order-3065")
  })
})
