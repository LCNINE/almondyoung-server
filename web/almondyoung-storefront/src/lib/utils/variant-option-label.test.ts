import { describe, expect, it } from "vitest"

import { getVariantOptionLabel } from "./variant-option-label"

describe("getVariantOptionLabel", () => {
  it("옵션 이름과 값을 기존 순서로 연결한다", () => {
    expect(
      getVariantOptionLabel(
        {
          options: [
            { option: { title: "굵기" }, value: "0.20" },
            { option: { title: "컬" }, value: "JC" },
            { option: { title: "길이" }, value: "7mm" },
          ],
        },
        "SKU-001"
      )
    ).toBe("굵기: 0.20 / 컬: JC / 길이: 7mm")
  })

  it("기본 옵션값과 실제 옵션이 섞이면 실제 옵션만 표시한다", () => {
    expect(
      getVariantOptionLabel({
        options: [
          { option: { title: "기본 옵션" }, value: "기본 옵션값" },
          { option: { title: "굵기" }, value: "0.20" },
        ],
      })
    ).toBe("굵기: 0.20")
  })

  it("기본 옵션값만 있으면 품번으로 되돌아가지 않는다", () => {
    expect(
      getVariantOptionLabel(
        { options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }] },
        "SKU-001"
      )
    ).toBeNull()
  })

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["빈 배열", []],
  ] as const)(
    "옵션 관계가 %s이면 유효한 대체 제목을 표시한다",
    (_case, options) => {
      expect(getVariantOptionLabel({ options }, "SKU-002")).toBe("SKU-002")
    }
  )

  it.each([undefined, null, "", "Default", "기본 옵션값"])(
    "대체 제목이 %s이면 표시 문구가 없다",
    (fallbackTitle) => {
      expect(getVariantOptionLabel({ options: [] }, fallbackTitle)).toBeNull()
    }
  )

  it("대체 제목을 생략하면 variant 제목을 자동 사용하지 않는다", () => {
    expect(getVariantOptionLabel({ title: "SKU-003", options: [] })).toBeNull()
  })
})
