// @vitest-environment jsdom
import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import beautytop from "@/i18n/messages/ko/beautytop.json"
import beautytopFlow from "@/i18n/messages/ko/beautytopFlow.json"
import { OpeningPickStep } from "./opening-pick-step"

vi.mock("@/components/shared/localized-client-link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name)!

describe("OpeningPickStep", () => {
  it("구를 고르기 전에는 다음으로 갈 수 없고, 고르면 그 동네 페이지로 간다", async () => {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="ko" messages={{ beautytop, beautytopFlow }}>
          <OpeningPickStep initialCategory="네일" initialGugun={null} />
        </NextIntlClientProvider>
      )
    )

    expect(button("구를 골라 주세요").disabled).toBe(true)

    await act(async () => button("속눈썹").click())
    await act(async () => button("강남구").click())

    const next = Array.from(host.querySelectorAll("a")).find(
      (a) => a.textContent === "강남구 속눈썹샵 보기"
    )!
    expect(decodeURIComponent(next.getAttribute("href")!)).toBe(
      "/beautytop/opening/강남구/속눈썹"
    )
    expect(button("강남구").getAttribute("aria-pressed")).toBe("true")
  })
})
