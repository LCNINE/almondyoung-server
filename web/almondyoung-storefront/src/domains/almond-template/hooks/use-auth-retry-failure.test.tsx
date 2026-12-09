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
