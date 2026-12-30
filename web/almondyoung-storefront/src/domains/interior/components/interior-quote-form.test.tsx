// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { submitInteriorQuote } from "@/lib/api/pim/interior-quotes"
import interior from "@/i18n/messages/ko/interior.json"
import { InteriorQuoteForm } from "./interior-quote-form"

vi.mock("@/lib/api/pim/interior-quotes", () => ({
  presignInteriorQuoteFile: vi.fn(),
  confirmInteriorQuoteFile: vi.fn(),
  submitInteriorQuote: vi.fn().mockResolvedValue({ ok: true }),
}))
vi.mock("next/image", () => ({ default: () => null }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string
    children: React.ReactNode
  }) => <a href={href}>{children}</a>,
}))

let root: Root
let box: HTMLDivElement

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Element.prototype.scrollTo = vi.fn()
  box = document.body.appendChild(document.createElement("div"))
  root = createRoot(box)
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ interior }}>
        <InteriorQuoteForm
          tours={[
            { id: "t1", name: "허니 오크" },
            { id: "t2", name: "세이지 문" },
          ]}
          pickedId="t1"
          contactName="홈랩스"
          customer={{ name: "김원장", phone: "010-0000-0000" }}
        />
      </NextIntlClientProvider>
    )
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

const button = (text: string) => {
  const found = Array.from(box.querySelectorAll("button")).find(
    (item) =>
      item.textContent === text || item.getAttribute("aria-label") === text
  )
  if (!found) throw new Error(`no button: ${text}`)
  return found
}
const click = (element: HTMLElement) => act(async () => element.click())
const type = (id: string, value: string) =>
  act(async () => {
    const input = box.querySelector<HTMLInputElement>(`#${id}`)!
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })

it("보던 매장이 골라진 채 시작해 다섯 단계를 지나 신청을 보낸다", async () => {
  expect(button("허니 오크").getAttribute("aria-pressed")).toBe("true")
  await click(button("색감"))
  await click(button("다음"))

  expect(button("다음").disabled).toBe(true)
  await type("quote-region", "부천 중동")
  await type("quote-area", "12")
  expect(box.textContent).toContain("약 40㎡예요")
  await click(button("다음"))

  await click(button("건너뛰기"))

  await click(button("바로"))
  await click(button("상담하고 정할게요"))
  await click(button("다음"))

  expect(box.querySelector<HTMLInputElement>("#quote-name")!.value).toBe(
    "김원장"
  )
  expect(button("견적 신청 보내기").disabled).toBe(true)
  await click(box.querySelector<HTMLInputElement>("[type=checkbox]")!)
  await click(button("견적 신청 보내기"))

  expect(submitInteriorQuote).toHaveBeenCalledWith(
    expect.objectContaining({
      tourIds: ["t1"],
      likes: ["COLOR"],
      region: "부천 중동",
      areaM2: 39.67,
      timing: "NOW",
      budget: "UNDECIDED",
      phone: "010-0000-0000",
      consent: true,
    })
  )
  expect(box.textContent).toContain("홈랩스에 보냈어요")
})

it("뒤로 가면 적던 내용이 남아 있다", async () => {
  await click(button("다음"))
  await type("quote-region", "부천 중동")
  await act(async () => {
    window.dispatchEvent(new PopStateEvent("popstate", { state: {} }))
  })
  expect(box.textContent).toContain("어떤 느낌이 좋으세요?")
  await click(button("다음"))
  expect(box.querySelector<HTMLInputElement>("#quote-region")!.value).toBe(
    "부천 중동"
  )
})
