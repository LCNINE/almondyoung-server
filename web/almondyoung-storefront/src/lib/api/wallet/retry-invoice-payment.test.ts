import { describe, expect, it, vi } from "vitest"

const apiMock = vi
  .fn()
  .mockResolvedValue({ invoiceId: "invoice-1", retried: true })
vi.mock("../api", () => ({ api: (...args: unknown[]) => apiMock(...args) }))

import { retryInvoicePaymentAction } from "./index"

describe("retryInvoicePaymentAction", () => {
  it("includes the idempotency key required by wallet write requests", async () => {
    await retryInvoicePaymentAction("invoice-1")

    expect(apiMock).toHaveBeenCalledWith(
      "wallet",
      "/v1/me/invoices/invoice-1/retry",
      expect.objectContaining({
        method: "POST",
        withAuth: true,
        headers: { "Idempotency-Key": expect.any(String) },
      })
    )
  })
})
