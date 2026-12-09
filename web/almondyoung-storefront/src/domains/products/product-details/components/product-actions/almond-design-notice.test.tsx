// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import { newDesign } from "@/domains/almond-template/lib/document"
import { AlmondDesignNotice } from "./almond-design-notice"

const load = vi.hoisted(() => vi.fn())

vi.mock("@/domains/almond-template/components/design-thumbnail", () => ({
  DesignThumbnail: () => null,
  loadDesign: load,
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
  load.mockReset()
})

async function render(design = newDesign("card")) {
  load.mockResolvedValue(design)
  await act(async () =>
    root.render(
      <NextIntlClientProvider
        locale="ko"
        messages={{ productDetail }}
        timeZone="Asia/Seoul"
      >
        <AlmondDesignNotice designId="d1" attached />
      </NextIntlClientProvider>
    )
  )
}

describe("시안 안내", () => {
  it("흐린 사진으로 진행한 시안이면 한 줄을 더 보인다", async () => {
    await render({ ...newDesign("card"), lowResAccepted: true })

    expect(host.textContent).toContain("흐린 사진이 있는 채로 진행했어요.")
  })

  it("아니면 보이지 않는다", async () => {
    await render()

    expect(host.textContent).not.toContain("흐린 사진")
  })

  it("시안을 불러오지 못하면 보이지 않는다", async () => {
    load.mockRejectedValue(new Error("fail"))
    await act(async () =>
      root.render(
        <NextIntlClientProvider
          locale="ko"
          messages={{ productDetail }}
          timeZone="Asia/Seoul"
        >
          <AlmondDesignNotice designId="d2" attached />
        </NextIntlClientProvider>
      )
    )

    expect(host.textContent).not.toContain("흐린 사진")
  })

  it("옵션을 고르는 버튼은 알려 줄 때만 보이고 누르면 고른다", async () => {
    load.mockResolvedValue(newDesign("card"))
    const onPick = vi.fn()
    await act(async () =>
      root.render(
        <NextIntlClientProvider
          locale="ko"
          messages={{ productDetail }}
          timeZone="Asia/Seoul"
        >
          <AlmondDesignNotice
            designId="d3"
            attached={false}
            pickSize={{ label: "시안 크기(90×50mm) 옵션 고르기", onPick }}
          />
        </NextIntlClientProvider>
      )
    )
    const button = host.querySelector("button")

    expect(button?.textContent).toBe("시안 크기(90×50mm) 옵션 고르기")

    await act(async () => button?.click())

    expect(onPick).toHaveBeenCalledTimes(1)
  })

  it("옵션을 고르는 버튼은 알려 주지 않으면 없다", async () => {
    await render()

    expect(host.querySelector("button")).toBeNull()
  })
})
