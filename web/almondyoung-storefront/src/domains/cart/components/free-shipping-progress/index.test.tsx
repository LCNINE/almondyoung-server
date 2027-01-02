import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import { expect, it } from "vitest"
import { ShippingGroupsProvider } from "@/contexts/shipping-groups-context"
import cart from "@/i18n/messages/ko/cart.json"

import { FreeShippingProgress } from "./index"

function renderProgress(showSeparateFreeNotice: boolean) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="ko"
      messages={{ cart }}
      timeZone="Asia/Seoul"
    >
      <ShippingGroupsProvider
        groups={[
          {
            code: "default",
            name: "기본배송",
            policy: {
              type: "conditional_free",
              baseFee: 2500,
              freeThreshold: 50_000,
            },
          },
          {
            code: "overseas",
            name: "해외 배송",
            policy: { type: "free", baseFee: 0 },
          },
        ]}
      >
        <FreeShippingProgress
          items={[
            {
              unit_price: 168_000,
              quantity: 1,
              product: { metadata: { shippingGroupCode: "overseas" } },
            },
            { unit_price: 1700, quantity: 1 },
          ]}
          showSeparateFreeNotice={showSeparateFreeNotice}
        />
      </ShippingGroupsProvider>
    </NextIntlClientProvider>
  )
}

it("따로 무료배송되는 상품이 금액에서 빠진다고 진행바 밑에 알린다", () => {
  const html = renderProgress(true)

  expect(html).toContain("48,300원 더 담으면 무료배송")
  expect(html).toContain("해외 배송 상품은 따로 무료배송돼요.")
})

it("안내를 켜지 않은 화면에는 진행바만 그린다", () => {
  expect(renderProgress(false)).not.toContain("따로 무료배송돼요")
})
