import { describe, expect, it } from "vitest"
import { countPendingRows } from "./pending-rows"

const rows = (over: Partial<Parameters<typeof countPendingRows>[0]> = {}) =>
  countPendingRows({
    itemCount: 12,
    columns: 2,
    nextPage: 2,
    totalCount: 40,
    limit: 12,
    ...over,
  })

describe("countPendingRows", () => {
  it("남은 상품이 차지할 줄 수만큼 잡는다", () => {
    // 28개 남음
    expect(rows()).toBe(14)
    expect(rows({ columns: 4 })).toBe(7)
    // 3개 남음
    expect(rows({ totalCount: 15 })).toBe(2)
  })

  it("많이 남아도 한 번에 60개까지만 잡는다", () => {
    expect(rows({ totalCount: 5000 })).toBe(30)
    expect(rows({ totalCount: 5000, itemCount: 60, limit: 60 })).toBe(30)
  })

  it("주소로 중간 페이지에 들어와도 앞 페이지를 뺀 나머지로 센다", () => {
    // 5페이지(49~60번째)만 화면에 있고 6페이지에 3개가 남았다
    expect(rows({ nextPage: 6, totalCount: 63 })).toBe(2)
  })

  it("마지막 줄에 빈칸이 있으면 다음 상품이 그 칸부터 채우는 것을 뺀다", () => {
    // 11개(6줄) + 12개 = 23개(12줄)
    expect(rows({ itemCount: 11, totalCount: 24 })).toBe(6)
    // 3열: 11개(4줄) + 1개 = 12개(4줄). 불러오는 중 표시가 들어갈 한 줄은 남긴다
    expect(rows({ itemCount: 11, columns: 3, totalCount: 13 })).toBe(1)
  })

  it("첫 묶음이 걸러져 비어 있어도 남은 상품 자리를 잡는다", () => {
    expect(rows({ itemCount: 0 })).toBe(14)
  })

  it("다음 묶음이 없으면 자리를 잡지 않는다", () => {
    expect(rows({ nextPage: null })).toBe(0)
  })

  it("전체 개수가 어긋나도 불러오는 중 표시가 들어갈 한 줄은 남긴다", () => {
    expect(rows({ totalCount: 0 })).toBe(1)
  })
})
