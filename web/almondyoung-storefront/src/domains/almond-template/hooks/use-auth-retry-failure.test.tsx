// @vitest-environment jsdom

import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import almondEditor from "@/i18n/messages/ko/almondEditor.json"
import { useAuthRetry } from "./use-auth-retry"

vi.mock("@packages/web-observability/browser", () => ({
  createBrowserLogger: () => ({ error: vi.fn(), warn: vi.fn() }),
}))

type SetMessage = (text: string, options?: unknown) => void

let container: HTMLDivElement
let root: Root
let api: ReturnType<typeof useAuthRetry>

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  )
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function Probe({ setMessage }: { setMessage: SetMessage }) {
  api = useAuthRetry(setMessage, "customer")

  return null
}

function mount(setMessage: SetMessage) {
  act(() => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ almondEditor }}>
        <Probe setMessage={setMessage} />
      </NextIntlClientProvider>
    )
  })
}

describe("useAuthRetry 실패 안내", () => {
  it("일반 실패는 다시 시도를 달아 알리고, 그 함수를 부르면 같은 작업이 다시 돈다", async () => {
    const setMessage = vi.fn<SetMessage>()
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined)
    mount(setMessage)

    await act(() => api.runAuthed(task, "저장하지 못했어요."))

    expect(setMessage).toHaveBeenCalledTimes(1)
    const [text, options] = setMessage.mock.calls[0] as [
      string,
      { retry?: () => void },
    ]
    expect(text).toBe("저장하지 못했어요.")
    expect(options.retry).toBeTypeOf("function")

    await act(async () => options.retry?.())

    expect(task).toHaveBeenCalledTimes(2)
  })

  it("로그인 창을 닫으면 아직 저장되지 않았다고 알린다", async () => {
    const setMessage = vi.fn<SetMessage>()
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(Object.assign(new Error("UNAUTHORIZED")))
    mount(setMessage)

    await act(() =>
      api.runAuthed(task, "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.")
    )

    expect(api.pendingFailure).toBe(
      "저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
    )

    act(() => api.dismissAuth())

    expect(api.pendingFailure).toBeNull()
    expect(setMessage).toHaveBeenCalledWith(almondEditor.auth.dismissed, {
      sticky: true,
    })
  })

  it("주문을 하다 닫으면 아직 주문하지 않았다고 알린다", async () => {
    const setMessage = vi.fn<SetMessage>()
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("UNAUTHORIZED"))
    mount(setMessage)

    await act(() =>
      api.runAuthed(
        task,
        "주문용 시안을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
      )
    )
    act(() => api.dismissAuth())

    expect(setMessage).toHaveBeenCalledWith(almondEditor.auth.dismissedOrder, {
      sticky: true,
    })
  })

  it("저장이나 주문이 아닌 일은 닫아도 저장 안내를 하지 않는다", async () => {
    const setMessage = vi.fn<SetMessage>()
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("UNAUTHORIZED"))
    mount(setMessage)

    await act(() => api.runAuthed(task, "글꼴을 올리지 못했습니다."))
    act(() => api.dismissAuth())

    expect(setMessage).not.toHaveBeenCalled()
  })

  it("배포 뒤 탭의 실패는 다시 시도 없이 남기기만 한다", async () => {
    const setMessage = vi.fn<SetMessage>()
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new UnrecognizedActionError("not found"))
    mount(setMessage)

    await act(() => api.runAuthed(task, "저장하지 못했어요."))

    expect(setMessage).toHaveBeenCalledWith(almondEditor.updatedReload, {
      sticky: true,
    })
  })
})
