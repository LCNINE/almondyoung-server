"use server"

import type { PrintProgressDto } from "@/lib/types/dto/print-orders"
import type { PrintProgress } from "@/lib/types/ui/print-orders"
import { api } from "../api"

// core 가 한 번에 받는 줄 id 상한
const LINE_IDS_PER_REQUEST = 100

export const listPrintProgress = async (
  lineIds: string[]
): Promise<PrintProgress[]> => {
  const chunks: string[][] = []
  for (let i = 0; i < lineIds.length; i += LINE_IDS_PER_REQUEST) {
    chunks.push(lineIds.slice(i, i + LINE_IDS_PER_REQUEST))
  }

  const results = await Promise.all(
    chunks.map((chunk) =>
      api<PrintProgressDto[]>("wms", "/store/print-orders/progress", {
        method: "GET",
        params: { lineIds: chunk.join(",") },
        withAuth: true,
      })
    )
  )

  return results.flat()
}
