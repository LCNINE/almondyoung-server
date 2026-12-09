// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ConfirmDialog } from "../components/confirm-dialog"
import { useConfirmState, type ConfirmState } from "./use-confirm"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

let root: Root
let host: HTMLDivElement
let state: ConfirmState

function Harness() {
  state = useConfirmState()

  return <ConfirmDialog state={state} />
}

const buttons = () =>
  Array.from(document.body.querySelectorAll("button")).map((b) => b.textContent)
const press = async (label: string) =>
  act(async () =>
    Array.from(document.body.querySelectorAll("button"))
      .find((b) => b.textContent === label)
      ?.click()
  )

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Harness />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe("확인창", () => {
  it("묻기 전에는 보이지 않는다", () => {
    expect(buttons()).toEqual([])
  })

  it("확인을 누르면 true 로 끝나고 닫힌다", async () => {
    let result: boolean | undefined
    await act(async () => {
      void state.confirm("나갈까요?").then((value) => (result = value))
    })

    expect(document.body.textContent).toContain("나갈까요?")

    await press("ok")

    expect(result).toBe(true)
    expect(buttons()).toEqual([])
  })

  it("취소를 누르면 false 로 끝난다", async () => {
    let result: boolean | undefined
    await act(async () => {
      void state.confirm("나갈까요?").then((value) => (result = value))
    })
    await press("cancel")

    expect(result).toBe(false)
    expect(buttons()).toEqual([])
  })

  it("Esc 로 닫으면 취소와 같다", async () => {
    let result: boolean | undefined
    await act(async () => {
      void state.confirm("나갈까요?").then((value) => (result = value))
    })
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
    })

    expect(result).toBe(false)
  })

  it("바깥 어두운 곳을 눌러 닫으면 취소와 같다", async () => {
    let result: boolean | undefined
    await act(async () => {
      void state.confirm("나갈까요?").then((value) => (result = value))
    })
    const overlay = document.body.querySelector('[data-slot="dialog-overlay"]')
    await act(async () => {
      overlay?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
      overlay?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(result).toBe(false)
  })

  it("물음이 떠 있는데 새로 물으면 앞의 물음은 취소로 끝난다", async () => {
    const results: string[] = []
    await act(async () => {
      void state.confirm("첫째").then((v) => results.push(`첫째 ${v}`))
    })
    await act(async () => {
      void state.confirm("둘째").then((v) => results.push(`둘째 ${v}`))
    })

    expect(results).toEqual(["첫째 false"])
    expect(document.body.textContent).toContain("둘째")

    await press("ok")

    expect(results).toEqual(["첫째 false", "둘째 true"])
  })

  it("물음이 떠 있는 채로 사라지면 취소로 끝난다", async () => {
    let result: boolean | undefined
    await act(async () => {
      void state.confirm("나갈까요?").then((value) => (result = value))
    })
    await act(async () => root.unmount())
    await act(async () => {})

    expect(result).toBe(false)

    root = createRoot(host)
  })
})
