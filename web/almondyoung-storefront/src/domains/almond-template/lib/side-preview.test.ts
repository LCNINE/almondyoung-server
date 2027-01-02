import { describe, expect, it } from "vitest"
import { newDesign } from "./document"
import { readSideDesign, SIDE_DESIGN } from "./side-preview"

const ADMIN = "https://admin.shop.example"
const PRODUCT = "0b6f5c3e-1d2a-4f7b-9c8d-123456789abc"
const design = newDesign("bizcard", PRODUCT)
const event = (origin: string, data: unknown) => ({ origin, data })

describe("readSideDesign", () => {
  it("어드민이 보낸 시안을 읽는다", () => {
    const read = readSideDesign(
      event(ADMIN, { type: SIDE_DESIGN, design }),
      ADMIN
    )

    expect(read).toMatchObject({ kind: "bizcard", productId: PRODUCT })
  })

  it("다른 출처이거나 허용 출처가 비었으면 버린다", () => {
    const data = { type: SIDE_DESIGN, design }

    expect(
      readSideDesign(event("https://evil.example", data), ADMIN)
    ).toBeNull()
    expect(readSideDesign(event("", data), "")).toBeNull()
  })

  it("다른 메시지는 버리고 깨진 시안은 알린다", () => {
    expect(readSideDesign(event(ADMIN, { type: "other" }), ADMIN)).toBeNull()
    expect(readSideDesign(event(ADMIN, null), ADMIN)).toBeNull()
    expect(
      readSideDesign(event(ADMIN, { type: SIDE_DESIGN, design: {} }), ADMIN)
    ).toBe("invalid")
  })
})
