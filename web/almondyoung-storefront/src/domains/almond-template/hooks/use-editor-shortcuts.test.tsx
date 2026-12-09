// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEditorShortcuts } from "./use-editor-shortcuts"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function Harness(props: Partial<Parameters<typeof useEditorShortcuts>[0]>) {
  useEditorShortcuts({
    issues: [],
    edgeWarnings: [],
    closeIssues: vi.fn(),
    preview: false,
    textDialog: null,
    saveDialog: false,
    loadDialog: false,
    selected: undefined,
    copied: [],
    hasGroup: false,
    editable: false,
    mergedGroup: false,
    canSave: false,
    setSelectedId: vi.fn(),
    setPreview: vi.fn(),
    setTextDialog: vi.fn(),
    setHelpOpen: vi.fn(),
    setSaveDialog: vi.fn(),
    setLoadDialog: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    copySelected: vi.fn(),
    pasteCopied: vi.fn(),
    cutSelected: vi.fn(),
    removeSelected: vi.fn(),
    nudgeSelected: vi.fn(),
    flipSelected: vi.fn(),
    togglePen: vi.fn(),
    togglePencil: vi.fn(),
    mergeGroup: vi.fn(),
    splitGroup: vi.fn(),
    setOrder: vi.fn(),
    selectAll: vi.fn(),
    duplicateSelected: vi.fn(),
    toggleLock: vi.fn(),
    save: vi.fn(),
    saveNamed: vi.fn(),
    ...props,
  })

  return null
}

describe("useEditorShortcuts 확인창", () => {
  it("Esc 는 막는 항목과 흰 띠 경고를 함께 닫는다", () => {
    const closeIssues = vi.fn()
    act(() =>
      root.render(
        <Harness
          issues={["막힘"]}
          edgeWarnings={["흰 띠"]}
          closeIssues={closeIssues}
        />
      )
    )

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })

    expect(closeIssues).toHaveBeenCalledTimes(1)
  })

  it("흰 띠 경고만 열려 있어도 확인창이 열린 것으로 보고 Delete 를 막는다", () => {
    const removeSelected = vi.fn()
    act(() =>
      root.render(
        <Harness
          issues={[]}
          edgeWarnings={["흰 띠"]}
          closeIssues={vi.fn()}
          editable
          removeSelected={removeSelected}
        />
      )
    )

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }))
    })

    expect(removeSelected).not.toHaveBeenCalled()
  })

  it("확인창이 떠 있으면 Esc 로 선택이나 창을 건드리지 않는다", () => {
    const setSelectedId = vi.fn()
    const setSaveDialog = vi.fn()
    act(() =>
      root.render(
        <Harness
          confirming
          setSelectedId={setSelectedId}
          setSaveDialog={setSaveDialog}
        />
      )
    )

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })

    expect(setSelectedId).not.toHaveBeenCalled()
    expect(setSaveDialog).not.toHaveBeenCalled()
  })

  it("확인창이 떠 있으면 Delete 와 저장 단축키도 멈춘다", () => {
    const removeSelected = vi.fn()
    const save = vi.fn()
    act(() =>
      root.render(
        <Harness
          confirming
          canSave
          editable
          removeSelected={removeSelected}
          save={save}
        />
      )
    )

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }))
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true })
      )
    })

    expect(removeSelected).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
})
