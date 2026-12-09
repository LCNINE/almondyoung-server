import { afterEach, describe, expect, it, vi } from "vitest"
import { newDesign } from "./document"
import { clearDraft, draftAction, readDraft, writeDraft } from "./draft-store"

const design = newDesign("pet", "")

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("draftAction", () => {
  it("임시본이 없으면 아무것도 안 한다", () => {
    expect(draftAction(null, false)).toBe("none")
    expect(draftAction(null, true)).toBe("none")
  })

  it("주문에서 돌아오면 묻지 않고 복원한다", () => {
    expect(draftAction({ design, savedAt: 1 }, true)).toBe("restore")
  })

  it("그 밖에는 이어서 할지 묻는다", () => {
    expect(draftAction({ design, savedAt: 1 }, false)).toBe("ask")
  })
})

describe("indexedDB 가 없을 때", () => {
  it("읽기는 null, 쓰기·지우기는 던지지 않는다", async () => {
    vi.stubGlobal("indexedDB", undefined)

    await expect(readDraft("k")).resolves.toBeNull()
    await expect(writeDraft("k", design)).resolves.toBeUndefined()
    await expect(clearDraft("k")).resolves.toBeUndefined()
  })
})
