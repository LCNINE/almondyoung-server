import { describe, expect, it } from "vitest"
import type { HttpTypes } from "@medusajs/types"
import { readOptionValueImages, variantOptionImage } from "./option-images"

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

describe("variantOptionImage", () => {
  const options = [
    { id: "opt_size", title: "사이즈" },
    { id: "opt_color", title: "색상" },
  ] as HttpTypes.StoreProductOption[]
  const imageOf = readOptionValueImages({
    optionValueImages: { 색상: { 블랙: "file-black" } },
  })
  const variant = (color: string) =>
    ({
      options: [
        { option_id: "opt_size", value: "S" },
        { option_id: "opt_color", value: color },
      ],
    }) as HttpTypes.StoreProductVariant

  it("finds the image of whichever option has one", () => {
    expect(variantOptionImage(variant("블랙"), options, imageOf)).toBe(
      "file-black"
    )
  })

  it("no image for the value is null", () => {
    expect(variantOptionImage(variant("핑크"), options, imageOf)).toBeNull()
  })
})
