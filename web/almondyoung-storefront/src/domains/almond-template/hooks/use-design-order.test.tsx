// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { newDesign } from "../lib/document"
import { useDesignOrder } from "./use-design-order"

const create = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "kr" }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("@/lib/api/file/upload", () => ({ uploadFile: vi.fn() }))
vi.mock("@/lib/api/ugc/almond-designs", () => ({ createAlmondDesign: create }))
vi.mock("../components/print-svg", () => ({
  printSvg: vi.fn(async () => "<svg/>"),
}))
vi.mock("../lib/design-images", () => ({
  uploadDesignImages: vi.fn(async (design: unknown) => design),
}))

let root: Root
let host: HTMLDivElement
let orderDesign: () => void

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  create.mockResolvedValue({ id: "d1" })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  create.mockReset()
})

async function order(lowResAccepted?: boolean, flagged = false) {
  function Harness() {
    orderDesign = useDesignOrder({
      design: flagged
        ? { ...newDesign("card"), lowResAccepted: true }
        : newDesign("card"),
      productId: "p",
      variantId: "",
      templateId: "",
      lowResAccepted,
      flushDraft: async () => true,
      runAuthed: async (task) => task(),
    }).orderDesign

    return null
  }

  await act(async () => root.render(<Harness />))
  await act(async () => orderDesign())
}

describe("주문용 시안 저장", () => {
  it("흐린 사진으로 진행했으면 시안에 표시를 남긴다", async () => {
    await order(true)

    expect(create.mock.calls[0][0].design.lowResAccepted).toBe(true)
  })

  it("아니면 표시 키가 없다", async () => {
    await order(false)

    expect("lowResAccepted" in create.mock.calls[0][0].design).toBe(false)
  })

  it("이미 표시가 있던 시안도 경고가 사라졌으면 보내는 시안에서 지운다", async () => {
    await order(false, true)

    expect("lowResAccepted" in create.mock.calls[0][0].design).toBe(false)
  })
})
