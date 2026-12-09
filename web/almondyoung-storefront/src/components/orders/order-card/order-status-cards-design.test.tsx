// @vitest-environment jsdom
import { act, type ComponentProps } from "react"
import { createRoot } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import mypage from "@/i18n/messages/ko/mypage.json"
import OrderStatusCards from "./order-status-cards"

vi.mock("@/lib/api/ugc/almond-designs", () => ({
  getAlmondDesign: vi.fn(() => new Promise(() => {})),
}))
vi.mock("@/hooks/api/use-add-to-cart", () => ({
  useAddToCart: () => ({ addToCart: vi.fn(), isLoading: false }),
}))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}))
vi.mock("@/domains/almond-template/components/design-thumbnail", () => ({
  DesignThumbnail: ({ id }: { id: string }) => <i data-design={id} />,
}))

const ID = "0b9d6b1e-5c0a-4a53-9d3c-8a1f2e3d4c5b"
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

it("시안이 있는 줄만 시안 썸네일 버튼을 그리고 링크 안에 넣지 않는다", async () => {
  await act(async () =>
    root.render(
      <NextIntlClientProvider
        locale="ko"
        messages={{
          mypage,
          almondEditor: { designLine: { zoom: "크게 보기", title: "시안" } },
        }}
      >
        <OrderStatusCards
          status="결제 완료"
          items={[
            {
              id: "a",
              title: "시안 줄",
              thumbnail: "t.png",
              href: "/products/p",
              price: "1원",
              almondDesignId: ID,
            },
            {
              id: "b",
              title: "일반 줄",
              thumbnail: "t.png",
              href: "/products/q",
              price: "1원",
            },
          ]}
        />
      </NextIntlClientProvider>
    )
  )

  const designs = host.querySelectorAll("[data-design]")

  expect(designs).toHaveLength(1)
  expect(designs[0].closest("a")).toBeNull()
  expect(designs[0].closest("button")).not.toBeNull()
  expect(host.querySelectorAll("img")).toHaveLength(1)
})
