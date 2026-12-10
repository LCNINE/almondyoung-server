// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { navigateTo } from "../../../lib/edit-link"
import { AuthDialog } from "./auth-dialog"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/kr/almond-template/edit",
}))
vi.mock("../../../lib/edit-link", async (original) => ({
  ...(await original<typeof import("../../../lib/edit-link")>()),
  navigateTo: vi.fn(),
}))

const SAVE = "저장하지 못했습니다. 잠시 후 다시 시도해 주세요."

let root: Root
let host: HTMLDivElement
const flushDraft = vi.fn(async (_options?: { force?: boolean }) => true)
const setMessage = vi.fn()

const render = async (
  compact: boolean,
  pendingFailure: string | null = SAVE,
  mode: "customer" | "designer" = "customer"
) =>
  act(async () =>
    root.render(
      createElement(AuthDialog, {
        editor: {
          authRequired: true,
          retryPending: vi.fn(),
          dismissAuth: vi.fn(),
          pendingFailure,
          compact,
          flushDraft,
          setMessage,
          mode,
        } as unknown as AlmondEditor,
      })
    )
  )

const clickLogin = async () => {
  const button = Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent === "login"
  )
  await act(async () => button?.click())
}

const returnTo = (path: string) =>
  `/kr/login?redirect_to=${encodeURIComponent(path)}`

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  window.history.replaceState(
    null,
    "",
    "/kr/almond-template/edit?product=p&size=90x50"
  )
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  flushDraft.mockImplementation(async () => true)
})

it("폰 배치에서 로그인을 누르면 임시본을 쓰고 같은 탭으로 로그인 페이지에 간다", async () => {
  const open = vi.spyOn(window, "open")
  await render(true)
  await clickLogin()

  expect(open).not.toHaveBeenCalled()
  expect(flushDraft).toHaveBeenCalledWith({ force: true })
  expect(navigateTo).toHaveBeenCalledWith(
    returnTo(
      "/kr/almond-template/edit?product=p&size=90x50&resume=1&after=save"
    )
  )
})

it("PC 에서 팝업이 막히면 같은 탭으로 간다", async () => {
  vi.spyOn(window, "open").mockReturnValue(null)
  await render(false)
  await clickLogin()

  expect(flushDraft).toHaveBeenCalledWith({ force: true })
  expect(navigateTo).toHaveBeenCalledWith(
    returnTo(
      "/kr/almond-template/edit?product=p&size=90x50&resume=1&after=save"
    )
  )
})

it("PC 에서 팝업이 열리면 지금처럼 팝업만 연다", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue({} as Window)
  await render(false)
  await clickLogin()

  expect(open).toHaveBeenCalledOnce()
  expect(navigateTo).not.toHaveBeenCalled()
  expect(flushDraft).not.toHaveBeenCalled()
})

it("저장도 주문도 아닌 일이면 임시본을 강제로 쓰지 않고 resume·after 없는 주소로 돌아온다", async () => {
  window.history.replaceState(
    null,
    "",
    "/kr/almond-template/edit?product=p&size=90x50&saved=s0"
  )
  await render(true, "저장된 시안 목록을 불러오지 못했습니다.")
  await clickLogin()

  expect(flushDraft).toHaveBeenCalledWith({ force: false })
  expect(navigateTo).toHaveBeenCalledWith(
    returnTo("/kr/almond-template/edit?product=p&size=90x50&saved=s0")
  )
})

it("글꼴 올리기는 after=font 로 돌아온다", async () => {
  await render(true, "글꼴을 올리지 못했습니다.")
  await clickLogin()

  expect(flushDraft).toHaveBeenCalledWith({ force: true })
  expect(navigateTo).toHaveBeenCalledWith(
    returnTo(
      "/kr/almond-template/edit?product=p&size=90x50&resume=1&after=font"
    )
  )
})

it("임시본이 다 써지기 전에는 로그인 페이지로 가지 않는다", async () => {
  let finish: (ok: boolean) => void = () => undefined
  flushDraft.mockImplementation(
    () => new Promise((resolve) => (finish = resolve))
  )
  await render(true)
  await clickLogin()

  expect(navigateTo).not.toHaveBeenCalled()

  await act(async () => finish(true))

  expect(navigateTo).toHaveBeenCalledOnce()
})

it("폰에서 임시본을 못 쓰면 가지 않고 팝업을 시도한다", async () => {
  flushDraft.mockImplementation(async () => false)
  const open = vi.spyOn(window, "open").mockReturnValue({} as Window)
  await render(true)
  await clickLogin()

  expect(navigateTo).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
  expect(setMessage).not.toHaveBeenCalled()
})

it("임시본도 못 쓰고 팝업도 막히면 가지 않고 안내를 남긴다", async () => {
  flushDraft.mockImplementation(async () => false)
  vi.spyOn(window, "open").mockReturnValue(null)
  await render(true)
  await clickLogin()

  expect(navigateTo).not.toHaveBeenCalled()
  expect(setMessage).toHaveBeenCalledWith("draftFailed", { sticky: true })
})

it("PC 에서 팝업이 막혔는데 임시본도 못 쓰면 가지 않고 안내를 남긴다", async () => {
  flushDraft.mockImplementation(async () => false)
  vi.spyOn(window, "open").mockReturnValue(null)
  await render(false)
  await clickLogin()

  expect(navigateTo).not.toHaveBeenCalled()
  expect(setMessage).toHaveBeenCalledWith("draftFailed", { sticky: true })
})

it("디자이너는 팝업이 막혀도 페이지를 떠나지 않고 팝업 허용을 안내한다", async () => {
  vi.spyOn(window, "open").mockReturnValue(null)
  await render(false, SAVE, "designer")
  await clickLogin()

  expect(flushDraft).not.toHaveBeenCalled()
  expect(navigateTo).not.toHaveBeenCalled()
  expect(setMessage).toHaveBeenCalledWith("popupBlocked", { sticky: true })
})
