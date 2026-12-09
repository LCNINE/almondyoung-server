// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { DesignLineThumbnail, almondDesignIdOf } from "./design-line-thumbnail"
import { getAlmondDesign } from "@/lib/api/ugc/almond-designs"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/api/ugc/almond-designs", () => ({ getAlmondDesign: vi.fn() }))

const UUID = "0b9f4c3e-1a2b-4c5d-8e6f-7a8b9c0d1e2f"
const design = {
  design: {
    version: 1,
    kind: "pet",
    background: "#ffffff",
    productId: "p",
    widthMm: 90,
    heightMm: 50,
    front: [],
    back: [],
  },
}

const cleanups: (() => Promise<void>)[] = []

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
})

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const render = async (node: React.ReactNode) => {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(node))
  cleanups.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  return host
}

it("시안 id 는 36자 uuid 형식일 때만 꺼낸다", () => {
  expect(almondDesignIdOf({ almond_design_id: UUID })).toBe(UUID)
  expect(almondDesignIdOf({})).toBeUndefined()
  expect(almondDesignIdOf(null)).toBeUndefined()
  expect(almondDesignIdOf(7)).toBeUndefined()
  expect(almondDesignIdOf({ almond_design_id: "abc" })).toBeUndefined()
  expect(
    almondDesignIdOf({ almond_design_id: "x".repeat(36) })
  ).toBeUndefined()
  expect(almondDesignIdOf({ almond_design_id: 12 })).toBeUndefined()
})

it("시안을 그리고 누르면 크게 보여 준다", async () => {
  vi.mocked(getAlmondDesign).mockResolvedValue(design as never)
  const host = await render(
    <DesignLineThumbnail id="design-open" fallback={<i data-testid="fb" />} />
  )
  const button = host.querySelector("button")!

  expect(button.getAttribute("aria-label")).toBe("zoom")
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(host.querySelector("svg")).not.toBeNull()

  await act(async () => button.click())

  const dialog = document.querySelector('[role="dialog"]')

  expect(dialog).not.toBeNull()
  expect(dialog!.querySelector("svg")).not.toBeNull()
})

it("시안을 못 불러오면 상품 이미지를 보여 준다", async () => {
  vi.mocked(getAlmondDesign).mockRejectedValue(new Error("403"))
  const host = await render(
    <DesignLineThumbnail id="design-fail" fallback={<i data-testid="fb" />} />
  )

  expect(host.querySelector('[data-testid="fb"]')).not.toBeNull()
  expect(host.querySelector("button")).toBeNull()
})

it("같은 시안을 두 번 그려도 한 번만 불러온다", async () => {
  vi.mocked(getAlmondDesign).mockResolvedValue(design as never)
  await render(
    <>
      <DesignLineThumbnail id="design-once" fallback={null} />
      <DesignLineThumbnail id="design-once" fallback={null} />
    </>
  )

  expect(getAlmondDesign).toHaveBeenCalledTimes(1)
})
