import { beforeEach, describe, expect, it, vi } from "vitest"

const { api } = vi.hoisted(() => ({ api: vi.fn() }))

vi.mock("../api", () => ({ api }))

import { listPrintProgress } from "./print-progress"

describe("listPrintProgress", () => {
  beforeEach(() => {
    api.mockReset()
  })

  it("does not call core without line ids", async () => {
    expect(await listPrintProgress([])).toEqual([])
    expect(api).not.toHaveBeenCalled()
  })

  it("splits 101 ids into two calls of at most 100 and merges the results", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `ordli_${i}`)
    api.mockImplementation(
      (
        _service: string,
        _path: string,
        init: { params: { lineIds: string } }
      ) =>
        Promise.resolve(
          init.params.lineIds.split(",").includes("ordli_100")
            ? [
                {
                  salesOrderLineId: "l100",
                  channelOrderItemId: "ordli_100",
                  status: "shipped",
                },
              ]
            : [
                {
                  salesOrderLineId: "l0",
                  channelOrderItemId: "ordli_0",
                  status: "received",
                },
              ]
        )
    )

    const result = await listPrintProgress(ids)

    expect(api).toHaveBeenCalledTimes(2)
    expect(api.mock.calls[0][2].params.lineIds.split(",")).toHaveLength(100)
    expect(api.mock.calls[1][2].params.lineIds).toBe("ordli_100")
    expect(result.map((row) => row.channelOrderItemId)).toEqual([
      "ordli_0",
      "ordli_100",
    ])
  })
})
