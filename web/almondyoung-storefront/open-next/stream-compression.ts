import zlib from "node:zlib"

export type StreamEncoding = "br" | "gzip"

// 5 는 11 보다 100배 가볍고 gzip 6 보다 작게 나온다(홈 HTML 2.6MB 기준 252KB / 348KB)
const BROTLI_QUALITY = 5

// 본문을 가질 수 없는 응답
const BODYLESS_STATUSES = new Set([204, 304])

const COMPRESSIBLE_TYPE =
  /^(text\/|application\/(json|javascript|xml|manifest\+json|ld\+json|rss\+xml)|image\/svg\+xml)/i

/**
 * 이 응답을 무엇으로 압축해 흘려보낼지. 압축하지 않을 응답이면 null.
 * CloudFront 는 content-length 가 없는 응답을 압축하지 않으므로 여기서 직접 한다.
 */
export function selectEncoding({
  method,
  statusCode,
  headers,
  acceptEncoding,
}: {
  method: string
  statusCode: number
  headers: Record<string, string | undefined>
  acceptEncoding: string | undefined
}): StreamEncoding | null {
  if (method === "HEAD" || BODYLESS_STATUSES.has(statusCode)) return null
  if (headers["content-encoding"]) return null
  if (!COMPRESSIBLE_TYPE.test(headers["content-type"] ?? "")) return null

  const accepted = (acceptEncoding ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => !/;\s*q=0(\.0*)?$/.test(part))
    .map((part) => part.split(";")[0])

  if (accepted.includes("br")) return "br"
  if (accepted.includes("gzip")) return "gzip"

  return null
}

/** 쓸 때마다 내보내는 압축기. flush 를 안 주면 첫 조각이 버퍼에 갇혀 스트리밍이 안 된다 */
export function createCompressor(encoding: StreamEncoding) {
  if (encoding === "br") {
    return zlib.createBrotliCompress({
      flush: zlib.constants.BROTLI_OPERATION_FLUSH,
      finishFlush: zlib.constants.BROTLI_OPERATION_FINISH,
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
    })
  }

  return zlib.createGzip({ flush: zlib.constants.Z_SYNC_FLUSH })
}
