import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { HelpDialog } from "./help-dialog"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

const render = (mode: "customer" | "designer") =>
  renderToStaticMarkup(
    createElement(HelpDialog, {
      editor: {
        setHelpOpen: vi.fn(),
        helpTab: "image",
        setHelpTab: vi.fn(),
        spec: { label: "명함", minImageDpi: 300, fileScale: 1 },
        mode,
        compact: false,
      } as unknown as AlmondEditor,
    })
  )

it("고객 이미지 도움말에 사진 형식과 자동 축소 안내가 나온다", () => {
  expect(render("customer")).toContain("upload.helpImage")
})

it("디자이너 이미지 도움말에는 나오지 않는다", () => {
  expect(render("designer")).not.toContain("upload.helpImage")
})
