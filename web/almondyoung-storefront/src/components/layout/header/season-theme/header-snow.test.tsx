// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HeaderSnow } from "./header-snow"

const { snow, startSnow } = vi.hoisted(() => {
  const snow = {
    setScene: vi.fn(),
    setIntensity: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    progress: () => 0.4,
  }

  return { snow, startSnow: vi.fn((..._args: unknown[]) => snow) }
})

vi.mock("@packages/season-snow", () => ({ startSnow }))
vi.mock("@packages/season-snow/device", () => ({ isLowEndDevice: () => false }))
vi.mock("@packages/season-snow/snow-caps.webp", () => ({
  default: { src: "/caps.webp" },
}))

const DAY_MS = 24 * 60 * 60 * 1000

let root: Root
let showHeader: (ratio: number) => Promise<void>

async function render(days: number) {
  const endsAt = new Date(Date.now() + days * DAY_MS).toISOString()

  await act(async () => {
    root.render(
      <header>
        <HeaderSnow themeId="theme-1" intensity="low" endsAt={endsAt} />
      </header>
    )
  })
  await act(() => vi.advanceTimersByTimeAsync(1000))
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.useFakeTimers()
  vi.clearAllMocks()
  window.sessionStorage.clear()
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(390)

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: object[]) => void) {
        showHeader = async (intersectionRatio) => {
          // 경계에 맞닿기만 해도 브라우저는 isIntersecting 을 true 로 준다
          callback([{ intersectionRatio, isIntersecting: true }])
          await vi.advanceTimersByTimeAsync(0)
        }
      }
      observe() {}
      disconnect() {}
    }
  )

  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("HeaderSnow", () => {
  it("헤더가 숨으면 멈추고 다시 보이면 이어 간다", async () => {
    await render(1)
    await showHeader(1)
    expect(startSnow).toHaveBeenCalledTimes(1)

    await showHeader(0)
    expect(snow.pause).toHaveBeenCalled()

    snow.resume.mockClear()
    await showHeader(1)
    expect(snow.resume).toHaveBeenCalledTimes(1)
    expect(startSnow).toHaveBeenCalledTimes(1)
  })

  it("한 달이 넘는 기간도 끝날 때까지 두고, 끝나면 멈춘다", async () => {
    await render(60)
    await showHeader(1)

    await vi.advanceTimersByTimeAsync(59 * DAY_MS)
    expect(snow.stop).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(DAY_MS)
    expect(snow.stop).toHaveBeenCalled()
  })

  it("다른 페이지로 옮기면 쌓인 만큼 이어서 시작한다", async () => {
    await render(1)
    await showHeader(1)
    await act(async () => root.unmount())

    root = createRoot(document.body.appendChild(document.createElement("div")))
    await render(1)
    await showHeader(1)

    expect(startSnow.mock.calls[1][2]).toMatchObject({ progress: 0.4 })
  })

  it("느린 기기로 판정되면 그 세션에서는 다시 띄우지 않는다", async () => {
    await render(1)
    await showHeader(1)

    const options = startSnow.mock.calls[0][2] as { onSlowDevice: () => void }
    options.onSlowDevice()
    await act(async () => root.unmount())

    root = createRoot(document.body.appendChild(document.createElement("div")))
    await render(1)
    await showHeader(1)

    expect(snow.stop).toHaveBeenCalled()
    expect(startSnow).toHaveBeenCalledTimes(1)
  })
})
