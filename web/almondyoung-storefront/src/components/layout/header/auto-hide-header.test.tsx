// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AutoHideHeader } from "./auto-hide-header"

let container: HTMLDivElement
let root: Root

const scrollTo = (y: number) =>
  act(() => {
    Object.defineProperty(window, "scrollY", { value: y, configurable: true })
    window.dispatchEvent(new Event("scroll"))
  })

const isHidden = () =>
  container.querySelector("header")!.classList.contains("-translate-y-full")

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true })

  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <AutoHideHeader>
        <button data-state="closed">카테고리</button>
      </AutoHideHeader>
    )
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("AutoHideHeader", () => {
  it("내리면 사라지고 조금 올리면 다시 나온다", () => {
    scrollTo(500)
    expect(isHidden()).toBe(true)

    scrollTo(495)
    expect(isHidden()).toBe(true)

    scrollTo(490)
    expect(isHidden()).toBe(false)
  })

  it("헤더 안의 창이 열려 있으면 내려도 사라지지 않는다", () => {
    container.querySelector("button")!.dataset.state = "open"

    scrollTo(500)
    expect(isHidden()).toBe(false)
  })
})
