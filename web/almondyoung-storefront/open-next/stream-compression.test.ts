import zlib from "node:zlib"
import { describe, expect, it } from "vitest"
import { createCompressor, selectEncoding } from "./stream-compression"

const select = (over: Partial<Parameters<typeof selectEncoding>[0]> = {}) =>
  selectEncoding({
    method: "GET",
    statusCode: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    acceptEncoding: "gzip, deflate, br",
    ...over,
  })

describe("selectEncoding", () => {
  it("브라우저가 받는 것 중 br, gzip 순으로 고른다", () => {
    expect(select()).toBe("br")
    expect(select({ acceptEncoding: "gzip" })).toBe("gzip")
    expect(select({ acceptEncoding: "br;q=0, gzip;q=0.8" })).toBe("gzip")
    expect(select({ acceptEncoding: undefined })).toBeNull()
  })

  it.each(["text/x-component", "application/json", "image/svg+xml"])(
    "%s 는 압축한다",
    (type) => {
      expect(select({ headers: { "content-type": type } })).toBe("br")
    }
  )

  it.each(["image/png", "font/woff2", "application/pdf", undefined])(
    "%s 는 압축하지 않는다",
    (type) => {
      expect(select({ headers: { "content-type": type } })).toBeNull()
    }
  )

  it("본문이 없거나 이미 압축된 응답은 건드리지 않는다", () => {
    expect(select({ method: "HEAD" })).toBeNull()
    expect(select({ statusCode: 204 })).toBeNull()
    expect(select({ statusCode: 304 })).toBeNull()
    expect(
      select({
        headers: { "content-type": "text/html", "content-encoding": "gzip" },
      })
    ).toBeNull()
  })
})

describe("createCompressor", () => {
  it.each([
    ["br", zlib.createBrotliDecompress],
    ["gzip", zlib.createGunzip],
  ] as const)(
    "%s 는 끝나기 전에도 앞 조각을 풀 수 있게 내보낸다",
    async (encoding, createDecompressor) => {
      const compressor = createCompressor(encoding)
      const output = compressor.pipe(createDecompressor())

      const first = new Promise<string>((resolve) =>
        output.once("data", (chunk) => resolve(String(chunk)))
      )
      compressor.write("<header>먼저</header>")

      expect(await first).toBe("<header>먼저</header>")
      compressor.end()
    }
  )
})
