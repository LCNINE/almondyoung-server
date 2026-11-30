"use client"

import { useCountryCode } from "@/hooks/use-country-code"
import type { HttpTypes } from "@medusajs/types"
import { useQueries } from "@tanstack/react-query"

type BestByKey = Record<string, HttpTypes.StoreProduct[]>

async function fetchBest(
  key: string,
  countryCode: string
): Promise<HttpTypes.StoreProduct[]> {
  const search = new URLSearchParams({ key, countryCode })
  const response = await fetch(`/api/home/interest-best?${search}`)

  if (!response.ok) throw new Error(`interest-best ${response.status}`)

  const body = (await response.json()) as {
    products: HttpTypes.StoreProduct[]
  }

  return body.products
}

/** 고른 분야의 베스트만 받는다. 서버가 함께 내려준 분야는 다시 부르지 않는다 */
export function useInterestBestProducts(
  selectedKeys: string[],
  initialBestByKey: BestByKey,
  customerId: string | undefined
) {
  const countryCode = useCountryCode()
  const results = useQueries({
    queries: selectedKeys.map((key) => ({
      queryKey: ["interest-best", countryCode, customerId ?? "guest", key],
      queryFn: () => fetchBest(key, countryCode),
      initialData: initialBestByKey[key],
      staleTime: 5 * 60 * 1000,
      retry: 1,
    })),
  })

  return {
    lists: results.map((result) => result.data ?? []),
    isLoading: results.some((result) => result.isLoading),
    isError: results.some((result) => result.isError && !result.data),
    retry: () =>
      results.forEach((result) => {
        if (result.isError) void result.refetch()
      }),
  }
}
