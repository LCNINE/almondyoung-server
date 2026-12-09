import { api } from "@/lib/api/api"
import { isCrawlerUserAgent } from "@/lib/search-visit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 2048
const FORWARD_TIMEOUT_MS = 2000

const done = () => new Response(null, { status: 204 })

/** 기록 실패는 검색에 영향을 주지 않는다 — 어떤 경우에도 204. 계정 정보는 싣지 않는다. */
export async function POST(request: Request): Promise<Response> {
  try {
    if (isCrawlerUserAgent(request.headers.get("user-agent"))) return done()

    const declared = Number(request.headers.get("content-length"))
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return done()

    const text = await request.text()
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return done()

    const body: unknown = JSON.parse(text)
    if (!body || typeof body !== "object" || Array.isArray(body)) return done()

    await api("search", "/search/products/clicks", {
      method: "POST",
      withAuth: false,
      timeout: FORWARD_TIMEOUT_MS,
      body,
    })
  } catch {
    // 삼킨다
  }
  return done()
}
