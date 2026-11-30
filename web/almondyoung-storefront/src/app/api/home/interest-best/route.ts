import { getBestProductsByCategory } from "@/domains/home/actions"
import { getRegion } from "@/lib/api/medusa/regions"
import {
  getCategoryByKey,
  INTEREST_BEST_LIMIT,
  isInterestKey,
} from "@/lib/constants/categories"
import { NextRequest, NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const DEFAULT_REGION = process.env.NEXT_PUBLIC_DEFAULT_REGION || "kr"

const NO_STORE = { "Cache-Control": "private, no-store" }

// 서버 액션은 앞선 액션(선택 저장)이 끝날 때까지 줄을 서므로 GET 라우트로 받는다
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const key = params.get("key") ?? ""
  const category = isInterestKey(key) ? getCategoryByKey(key) : undefined

  if (!category) {
    return NextResponse.json(
      { error: "invalid_key" },
      { status: 400, headers: NO_STORE }
    )
  }

  try {
    const region = await getRegion(params.get("countryCode") ?? DEFAULT_REGION)
    const products = await getBestProductsByCategory({
      handle: category.handle,
      regionId: region?.id,
      limit: INTEREST_BEST_LIMIT,
    })

    return NextResponse.json({ products }, { headers: NO_STORE })
  } catch (error) {
    console.error(`[interest-best] failed (key=${key}):`, error)

    return NextResponse.json(
      { error: "upstream_error" },
      { status: 502, headers: NO_STORE }
    )
  }
}
