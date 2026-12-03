import { beforeEach, describe, expect, it, vi } from "vitest"

const requests = vi.hoisted(() => ({
  list: vi.fn(),
  retrieve: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock("@/lib/config/medusa", () => ({
  sdk: {
    store: { order: { list: requests.list, retrieve: requests.retrieve } },
    client: { fetch: requests.fetch },
  },
}))
vi.mock("../../data/cookies", () => ({
  getAuthHeaders: async () => ({ authorization: "Bearer test-token" }),
  getCacheOptions: async () => ({}),
}))
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))
vi.mock("./auth-utils", () => ({ handleMedusaAuthError: vi.fn() }))
vi.mock("@lib/utils/medusa-error", () => ({ default: vi.fn() }))

import { getOrder, getOrders } from "./orders"
import { getCustomerOrders } from "./customer"

const optionFields = ["*items.variant.options", "*items.variant.options.option"]

beforeEach(() => {
  vi.clearAllMocks()
  requests.list.mockResolvedValue({ orders: [], count: 0 })
  requests.retrieve.mockResolvedValue({ order: { id: "order_1" } })
  requests.fetch.mockResolvedValue({ orders: [], count: 0 })
})

describe("주문 조회 옵션 관계 필드", () => {
  it("일반 주문 목록에 옵션 이름과 값을 요청한다", async () => {
    await getOrders()

    const query = requests.list.mock.calls[0][0] as {
      fields: string
      order: string
    }
    expect(query.fields.split(",")).toEqual(
      expect.arrayContaining(optionFields)
    )
    expect(query.order).toBe("-created_at")
  })

  it("날짜 필터 주문 목록에도 같은 필드를 요청한다", async () => {
    await getOrders({
      dateFrom: "2026-01-01T00:00:00Z",
      dateTo: "2026-01-31T23:59:59Z",
    })

    const [path, options] = requests.fetch.mock.calls[0] as [
      string,
      {
        query: {
          fields: string
          created_at: Record<string, string>
          order: string
        }
      },
    ]
    expect(path).toBe("/store/orders-list")
    expect(options.query.fields.split(",")).toEqual(
      expect.arrayContaining(optionFields)
    )
    expect(options.query.created_at).toEqual({
      $gte: "2026-01-01T00:00:00Z",
      $lte: "2026-01-31T23:59:59Z",
    })
    expect(options.query.order).toBe("-created_at")
  })

  it("주문 상세에 옵션 이름과 값을 요청한다", async () => {
    await getOrder("order_1")

    const query = requests.retrieve.mock.calls[0][1] as { fields: string }
    expect(query.fields.split(",")).toEqual(
      expect.arrayContaining(optionFields)
    )
  })

  it("고객 주문 목록에 옵션 이름과 값을 요청한다", async () => {
    await getCustomerOrders()

    const query = requests.list.mock.calls[0][0] as { fields: string }
    expect(query.fields.split(",")).toEqual(
      expect.arrayContaining(optionFields)
    )
  })
})
