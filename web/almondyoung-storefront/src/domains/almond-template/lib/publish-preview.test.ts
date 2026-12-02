import { describe, expect, it } from "vitest"
import {
  PREVIEW_DRAFT,
  adminOriginOf,
  isTemplateId,
  readPreviewDraft,
} from "./publish-preview"

const ADMIN = "https://admin.example.com"

const draft = {
  name: "꽃집 명함",
  priceFrom: 12000,
  shippingFee: 3000,
  options: [{ group: "용지", values: ["무코팅", "무광코팅"] }],
  description: "어울리는 샵",
}

const message = (data: unknown, origin = ADMIN) => ({ origin, data })

describe("readPreviewDraft", () => {
  it("어드민 출처의 올바른 초안을 읽는다", () => {
    expect(
      readPreviewDraft(message({ type: PREVIEW_DRAFT, draft }), ADMIN)
    ).toEqual(draft)
  })

  it("가격·배송비가 없으면 null 로 받는다", () => {
    const empty = { ...draft, priceFrom: null, shippingFee: null }

    expect(
      readPreviewDraft(message({ type: PREVIEW_DRAFT, draft: empty }), ADMIN)
    ).toEqual(empty)
  })

  it("다른 출처의 메시지는 버린다", () => {
    expect(
      readPreviewDraft(
        message({ type: PREVIEW_DRAFT, draft }, "https://evil.example.com"),
        ADMIN
      )
    ).toBeNull()
  })

  it("허용 출처가 설정되지 않았으면 모두 버린다", () => {
    expect(
      readPreviewDraft(message({ type: PREVIEW_DRAFT, draft }), "")
    ).toBeNull()
  })

  it("종류가 다른 메시지는 버린다", () => {
    expect(
      readPreviewDraft(message({ type: "something-else", draft }), ADMIN)
    ).toBeNull()
    expect(readPreviewDraft(message("hello"), ADMIN)).toBeNull()
  })

  it.each([
    ["초안이 없음", undefined],
    ["이름이 문자열이 아님", { ...draft, name: 1 }],
    ["가격이 문자열", { ...draft, priceFrom: "12000" }],
    ["배송비가 NaN", { ...draft, shippingFee: Number.NaN }],
    ["옵션이 배열이 아님", { ...draft, options: {} }],
    ["옵션 값에 숫자", { ...draft, options: [{ group: "용지", values: [1] }] }],
    ["옵션 그룹 이름 없음", { ...draft, options: [{ values: ["a"] }] }],
    ["설명이 없음", { ...draft, description: undefined }],
    ["설명 키가 빠짐", (({ description: _, ...rest }) => rest)(draft)],
    ["모르는 키가 섞임", { ...draft, extra: true }],
    [
      "옵션에 모르는 키가 섞임",
      { ...draft, options: [{ group: "용지", values: ["a"], extra: 1 }] },
    ],
  ])("모양이 틀린 초안은 버린다: %s", (_, broken) => {
    expect(
      readPreviewDraft(message({ type: PREVIEW_DRAFT, draft: broken }), ADMIN)
    ).toBeNull()
  })

  it("메시지에 모르는 키가 섞이면 버린다", () => {
    expect(
      readPreviewDraft(
        message({ type: PREVIEW_DRAFT, draft, extra: true }),
        ADMIN
      )
    ).toBeNull()
  })
})

describe("isTemplateId", () => {
  it("UUID 만 받는다", () => {
    expect(isTemplateId("0b6f5c3e-1d2a-4f7b-9c8d-123456789abc")).toBe(true)
    expect(isTemplateId("")).toBe(false)
    expect(
      isTemplateId(
        "../../almond-templates/0b6f5c3e-1d2a-4f7b-9c8d-123456789abc"
      )
    ).toBe(false)
    expect(isTemplateId("0b6f5c3e-1d2a-4f7b-9c8d-123456789abc/x")).toBe(false)
  })
})

describe("adminOriginOf", () => {
  it("쇼핑몰 도메인의 admin 하위 도메인을 쓰고, 따로 정하면 그 값을 쓴다", () => {
    expect(adminOriginOf({ NEXT_PUBLIC_BACKEND_DOMAIN: "shop.example" })).toBe(
      "https://admin.shop.example"
    )
    expect(
      adminOriginOf({
        NEXT_PUBLIC_ADMIN_ORIGIN: "http://localhost:8002",
        NEXT_PUBLIC_BACKEND_DOMAIN: "shop.example",
      })
    ).toBe("http://localhost:8002")
    expect(adminOriginOf({})).toBe("")
  })
})
