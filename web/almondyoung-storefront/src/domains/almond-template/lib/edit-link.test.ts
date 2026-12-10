import { describe, expect, it } from "vitest"
import {
  afterOfFailure,
  editQuery,
  leaveDestination,
  loginReturnUrl,
  resumeHref,
} from "./edit-link"

describe("loginReturnUrl", () => {
  it("현재 주소에 resume=1 과 after 를 붙인다", () => {
    expect(
      loginReturnUrl(
        "https://x/kr/almond-template/edit?product=p&size=90x50",
        "save"
      )
    ).toBe("/kr/almond-template/edit?product=p&size=90x50&resume=1&after=save")
  })

  it("이어서 할 일이 없으면 resume 과 after 를 모두 뗀 편집 주소다", () => {
    expect(
      loginReturnUrl("https://x/kr/e?product=p&resume=1&after=save", null)
    ).toBe("/kr/e?product=p")
  })

  it("이미 있는 resume 과 after 는 하나씩만 남긴다", () => {
    expect(
      loginReturnUrl("https://x/kr/e?product=p&resume=1&after=order", "save")
    ).toBe("/kr/e?product=p&resume=1&after=save")
  })

  it("실패 문구를 하려던 일로 옮기고 그 밖은 null 이다", () => {
    expect(
      afterOfFailure("저장하지 못했습니다. 잠시 후 다시 시도해 주세요.")
    ).toBe("save")
    expect(
      afterOfFailure(
        "주문용 시안을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
      )
    ).toBe("order")
    expect(
      afterOfFailure(
        "내 디자인에 저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
      )
    ).toBe("saveAs")
    expect(afterOfFailure("글꼴을 올리지 못했습니다.")).toBe("font")
    expect(afterOfFailure("저장된 시안 목록을 불러오지 못했습니다.")).toBeNull()
    expect(afterOfFailure(null)).toBeNull()
  })
})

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

describe("leaveDestination", () => {
  const same = {
    referrer: "https://almondyoung.com/kr/products/p",
    origin: "https://almondyoung.com",
    historyLength: 3,
    countryCode: "kr",
  }

  it("같은 사이트에서 왔고 기록이 있으면 뒤로 간다", () => {
    expect(leaveDestination(same)).toBe("back")
  })

  it("다른 사이트에서 바로 왔으면 템플릿 목록으로 간다", () => {
    expect(
      leaveDestination({ ...same, referrer: "https://search.example/q" })
    ).toBe("/kr/almond-template")
  })

  it("이전 주소가 비었으면 템플릿 목록으로 간다", () => {
    expect(leaveDestination({ ...same, referrer: "" })).toBe(
      "/kr/almond-template"
    )
  })

  it("기록이 하나뿐이면 템플릿 목록으로 간다", () => {
    expect(leaveDestination({ ...same, historyLength: 1 })).toBe(
      "/kr/almond-template"
    )
  })

  it("출처 앞부분만 같은 다른 사이트는 같은 사이트가 아니다", () => {
    expect(
      leaveDestination({
        ...same,
        referrer: "https://almondyoung.com.evil.example/x",
      })
    ).toBe("/kr/almond-template")
  })
})
