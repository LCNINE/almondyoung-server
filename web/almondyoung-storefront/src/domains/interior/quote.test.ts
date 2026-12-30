import { describe, expect, it } from "vitest"
import {
  convertedArea,
  isStepReady,
  isUploading,
  quoteFileProblem,
  toM2,
  toQuoteRequest,
  type QuoteDraft,
} from "./quote"

const draft = (patch: Partial<QuoteDraft> = {}): QuoteDraft => ({
  id: "q1",
  tourIds: ["t1"],
  likes: [],
  region: "부천 중동",
  area: "12",
  unit: "pyeong",
  timing: "NOW",
  budget: "UNDECIDED",
  note: " ",
  name: "김원장",
  phone: "010-0000-0000",
  consent: true,
  files: [],
  ...patch,
})
const lease = { key: "a", kind: "lease" as const, name: "계약서", fileId: "f1" }

describe("넓이", () => {
  it("평과 제곱미터를 서로 바꾼다", () => {
    expect(toM2("12", "pyeong")).toBe(39.67)
    expect(toM2("40", "m2")).toBe(40)
    expect(convertedArea("12", "pyeong")).toBe(40)
    expect(convertedArea("40", "m2")).toBe(12.1)
    expect(toM2("", "pyeong")).toBeNull()
    expect(toM2("1.2.3", "pyeong")).toBeNull()
  })
})

describe("isStepReady", () => {
  it("느낌 사진은 꼭 하나 골라야 한다", () => {
    expect(isStepReady(draft(), 1)).toBe(true)
    expect(isStepReady(draft({ tourIds: [] }), 1)).toBe(false)
  })

  it("평수를 모르면 계약서로 넘어간다", () => {
    expect(isStepReady(draft({ area: "" }), 2)).toBe(false)
    expect(isStepReady(draft({ area: "", files: [lease] }), 2)).toBe(true)
    expect(isStepReady(draft({ region: " " }), 2)).toBe(false)
  })

  it("전화번호 형식과 동의를 본다", () => {
    expect(isStepReady(draft(), 5)).toBe(true)
    expect(isStepReady(draft({ phone: "0101" }), 5)).toBe(false)
    expect(isStepReady(draft({ consent: false }), 5)).toBe(false)
  })
})

describe("toQuoteRequest", () => {
  it("다 올라간 파일만 싣고 빈 칸은 뺀다", () => {
    const files = [lease, { key: "b", kind: "site" as const, name: "현장" }]

    expect(isUploading(draft({ files }))).toBe(true)
    expect(toQuoteRequest(draft({ files }))).toMatchObject({
      areaM2: 39.67,
      note: undefined,
      files: [{ fileId: "f1", kind: "lease" }],
    })
    expect(toQuoteRequest(draft({ timing: null }))).toBeNull()
  })
})

describe("quoteFileProblem", () => {
  it("동영상은 현장 자료로만 받는다", () => {
    expect(quoteFileProblem("site", { type: "video/mp4", size: 1 })).toBeNull()
    expect(quoteFileProblem("plan", { type: "video/mp4", size: 1 })).toBe(
      "type"
    )
    expect(quoteFileProblem("site", { type: "image/svg+xml", size: 1 })).toBe(
      "type"
    )
    expect(quoteFileProblem("site", { type: "image/heic", size: 1 })).toBeNull()
    expect(
      quoteFileProblem("site", { type: "video/mp4", size: 300 * 1024 * 1024 })
    ).toBe("size")
  })
})
