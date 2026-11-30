import { describe, expect, it } from "vitest"
import { orderOptionLabel } from "./order-option-label"

describe("orderOptionLabel", () => {
  it("옵션 이름과 값을 이어 붙인다", () => {
    expect(
      orderOptionLabel({
        variant_title: "SKU-001",
        variant: {
          title: "SKU-001",
          options: [
            { option: { title: "굵기" }, value: "0.20" },
            { option: { title: "컬" }, value: "JC" },
          ],
        },
      })
    ).toBe("굵기: 0.20 / 컬: JC")
  })

  it("옵션 없는 상품은 자리 채움 값을 보이지 않는다", () => {
    expect(
      orderOptionLabel({
        variant_title: "기본 품목",
        variant: {
          title: "기본 품목",
          options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
        },
      })
    ).toBeNull()
  })

  it("일부 옵션만 자리 채움 값이면 그 옵션만 뺀다", () => {
    expect(
      orderOptionLabel({
        variant: {
          options: [
            { option: { title: "컬" }, value: "JC" },
            { option: { title: "길이" }, value: "기본 옵션값" },
          ],
        },
      })
    ).toBe("컬: JC")
  })

  it("옵션 이름이 없으면 값만 보인다", () => {
    expect(
      orderOptionLabel({ variant: { options: [{ option: null, value: "0.20" }] } })
    ).toBe("0.20")
  })

  it("옵션 정보가 없으면 품목 제목을 보인다", () => {
    expect(
      orderOptionLabel({ variant: { title: "SKU-001", options: [] } })
    ).toBe("SKU-001")
  })

  it("품목이 삭제됐으면 주문 때 저장된 제목을 보인다", () => {
    expect(orderOptionLabel({ variant: null, variant_title: "JC / 7mm" })).toBe(
      "JC / 7mm"
    )
  })

  it.each(["Default", "기본 품목", null])(
    "품목 제목이 %s 이면 보이지 않는다",
    (title) => {
      expect(orderOptionLabel({ variant_title: title })).toBeNull()
    }
  )
})
