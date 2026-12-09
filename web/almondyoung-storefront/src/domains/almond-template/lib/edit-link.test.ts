import { describe, expect, it } from "vitest"
import { editQuery, resumeHref } from "./edit-link"

describe("edit-link", () => {
  it("편집 화면이 쓰는 키만 순서대로 남긴다", () => {
    expect(
      editQuery("?product=p1&variant=v1&size=90x50&template=t1&resume=1&x=evil")
    ).toBe("product=p1&variant=v1&size=90x50&template=t1")
  })

  it("값 없는 키는 뺀다", () => {
    expect(editQuery("product=p1&saved=")).toBe("product=p1")
  })

  it("product 가 있으면 이어 하기 주소를 만든다", () => {
    expect(resumeHref("product=p1&size=90x50")).toBe(
      "/almond-template/edit?product=p1&size=90x50&resume=1"
    )
  })

  it("product 가 없으면 주소를 만들지 않는다", () => {
    expect(resumeHref("redirect=https://evil.example")).toBeUndefined()
    expect(resumeHref(null)).toBeUndefined()
  })
})
