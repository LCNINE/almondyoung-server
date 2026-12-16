import { describe, expect, it } from "vitest"
import { readOptionValueImages } from "./option-images"

describe("readOptionValueImages", () => {
  const imageOf = readOptionValueImages({
    optionValueImages: { 색상: { 블랙: "file-black", 핑크: "" } },
  })

  it("returns the file id for a mapped value", () => {
    expect(imageOf("색상", "블랙")).toBe("file-black")
  })

  it("missing key is null", () => {
    expect(imageOf("색상", "화이트")).toBeNull()
  })

  it("empty string is null", () => {
    expect(imageOf("색상", "핑크")).toBeNull()
  })

  it("unknown option title is null", () => {
    expect(imageOf("사이즈", "블랙")).toBeNull()
  })

  it("non-object metadata is null", () => {
    expect(readOptionValueImages(null)("색상", "블랙")).toBeNull()
    expect(
      readOptionValueImages({ optionValueImages: "" })("색상", "블랙")
    ).toBeNull()
    expect(
      readOptionValueImages({ optionValueImages: { 색상: "x" } })(
        "색상",
        "블랙"
      )
    ).toBeNull()
  })
})
