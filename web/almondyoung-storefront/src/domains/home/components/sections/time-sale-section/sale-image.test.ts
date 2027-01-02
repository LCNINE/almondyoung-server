import { expect, it } from "vitest"
import { saleProductImage } from "./sale-image"

const SRC = "https://file.example.com/files/public/f1"

it("타임세일 상품 이미지는 최적화 경로로 나간다", () => {
  const image = saleProductImage(SRC, 2)

  expect(image.src).toContain(`/_next/image?url=${encodeURIComponent(SRC)}`)
  expect(image.srcSet).toContain("/_next/image?url=")
})

it("칸 수에 맞는 크기를 고르게 한다", () => {
  expect(saleProductImage(SRC, 2).sizes).toBe("(max-width: 1279px) 50vw, 640px")
  expect(saleProductImage(SRC, 6).sizes).toBe("(max-width: 1279px) 17vw, 214px")
})
