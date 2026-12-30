import { NextRequest, NextResponse } from "next/server"
import {
  backendTenantHeaders,
  requireBackendBaseUrl,
} from "@/lib/config/backend"

export const dynamic = "force-dynamic"

// 시공사가 견적 신청 메일에서 여는 자료 링크. 권한은 core 가 주소 속 열쇠로 본다
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string; fileId: string }> }
) {
  const { token, fileId } = await params
  const res = await fetch(
    `${requireBackendBaseUrl("pim")}/store/interior-quotes/shared/${encodeURIComponent(token)}/files/${encodeURIComponent(fileId)}`,
    {
      headers: backendTenantHeaders("pim"),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }
  ).catch(() => null)

  if (!res?.ok) {
    const gone = res !== null && res.status < 500

    return new NextResponse(
      gone
        ? "열 수 없는 링크예요. 기한이 지났을 수 있어요."
        : "잠시 뒤 다시 열어 주세요.",
      {
        status: gone ? 404 : 502,
        headers: { "content-type": "text/plain; charset=utf-8" },
      }
    )
  }

  const { url } = (await res.json()) as { url: string }
  const response = NextResponse.redirect(url, 302)
  response.headers.set("cache-control", "no-store")
  response.headers.set("referrer-policy", "no-referrer")

  return response
}
