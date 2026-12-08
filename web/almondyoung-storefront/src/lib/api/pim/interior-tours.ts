import "server-only"

import type {
  InteriorTourCategoryDto,
  InteriorTourDto,
} from "@/lib/types/dto/interior-tour"
import { isInteriorTourId } from "@/domains/interior/tours"
import { api } from "../api"
import { HttpApiError } from "../api-error"

const NEXT_OPTIONS = { tags: ["interior-tours"], revalidate: 60 }

export async function listPublicInteriorTours(): Promise<InteriorTourDto[]> {
  return await api<InteriorTourDto[]>("pim", "/interior-tours/public", {
    method: "GET",
    withAuth: false,
    next: NEXT_OPTIONS,
  })
}

export async function getPublicInteriorTour(
  id: string
): Promise<InteriorTourDto | null> {
  if (!isInteriorTourId(id)) {
    return null
  }

  try {
    return await api<InteriorTourDto>("pim", `/interior-tours/public/${id}`, {
      method: "GET",
      withAuth: false,
      next: NEXT_OPTIONS,
    })
  } catch (error) {
    if (error instanceof HttpApiError && error.status === 404) return null

    throw error
  }
}

export async function listInteriorTourCategories(): Promise<
  InteriorTourCategoryDto[]
> {
  return await api<InteriorTourCategoryDto[]>(
    "pim",
    "/interior-tour-categories",
    {
      method: "GET",
      withAuth: false,
      next: NEXT_OPTIONS,
    }
  )
}
