// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useToastState } from "./use-toast-state"

let container: HTMLDivElement
let root: Root
let api: ReturnType<typeof useToastState>

function Probe() {
  api = useToastState()

  return null
}

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<Probe />))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("useToastState", () => {
  it("일반 안내는 3초 뒤에 사라진다", () => {
    act(() => api.setMessage("안녕"))
    expect(api.toast.text).toBe("안녕")

    act(() => vi.advanceTimersByTime(3000))

    expect(api.toast.text).toBe("")
  })

  it("sticky 안내는 3초가 지나도 남고 닫기로 닫는다", () => {
    act(() => api.setMessage("실패", { sticky: true }))

    act(() => vi.advanceTimersByTime(5000))
    expect(api.toast.text).toBe("실패")

    act(() => api.dismissMessage())
    expect(api.toast.text).toBe("")
  })

  it("일반 안내 뒤에 sticky 안내가 오면 옛 타이머가 새 안내를 지우지 않는다", () => {
    act(() => api.setMessage("일반"))
    act(() => vi.advanceTimersByTime(2000))
    act(() => api.setMessage("실패", { retry: () => undefined }))

    act(() => vi.advanceTimersByTime(5000))

    expect(api.toast.text).toBe("실패")
  })
})
