"use server"

import type { PrintProgressDto } from "@/lib/types/dto/print-orders"
import type { PrintProgress } from "@/lib/types/ui/print-orders"
import { api } from "../api"

export const listPrintProgress = async (
  lineIds: string[]
): Promise<PrintProgress[]> => {
  if (lineIds.length === 0) return []

  return api<PrintProgressDto[]>("wms", "/store/print-orders/progress", {
    method: "GET",
    params: { lineIds: lineIds.join(",") },
    withAuth: true,
  })
}
