import type { HttpTypes } from "@medusajs/types"
import { listProducts } from "@/lib/api/medusa/products"
import { chunk } from "@/lib/utils/time-sale-pagination"

// /store/products 한 번에 받을 id 수. 넘으면 나눠 동시에 부른다.
const IDS_PER_REQUEST = 50

/**
 * 앞에서부터 나눠 받으며 조건에 맞는 상품이 count 개 모이면 멈춘다. 품절이 섞여도 칸을 채우면서,
 * 대부분은 첫 묶음 하나로 끝난다.
 */
export async function fetchUntilFilled<T extends { id: string }>({
  candidates,
  count,
  batchSize,
  fetchBatch,
  keep,
}: {
  candidates: T[]
  count: number
  batchSize: number
  fetchBatch: (ids: string[]) => Promise<HttpTypes.StoreProduct[]>
  keep: (products: HttpTypes.StoreProduct[]) => HttpTypes.StoreProduct[]
}): Promise<{ fetched: HttpTypes.StoreProduct[]; shown: T[] }> {
  const fetched: HttpTypes.StoreProduct[] = []
  let shown: T[] = []

  for (const part of chunk(candidates, batchSize)) {
    fetched.push(...(await fetchBatch(part.map((candidate) => candidate.id))))

    const available = new Set(keep(fetched).map((product) => product.id))
    shown = candidates
      .filter((candidate) => available.has(candidate.id))
      .slice(0, count)

    if (shown.length >= count) break
  }

  return { fetched, shown }
}

// id 목록의 상품을 /store/products 로 조회한다(멤버십 은닉 미들웨어를 반드시 거친다).
export async function fetchProductsByIds(
  ids: string[],
  regionId: string | undefined
): Promise<HttpTypes.StoreProduct[]> {
  const pages = await Promise.all(
    chunk(ids, IDS_PER_REQUEST).map((part) =>
      listProducts({
        queryParams: { id: part, limit: part.length },
        regionId,
      })
    )
  )

  return pages.flatMap((page) => page.response.products)
}
