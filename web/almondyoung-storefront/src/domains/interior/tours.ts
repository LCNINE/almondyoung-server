import type {
  InteriorTourCategoryDto,
  InteriorTourDto,
} from "@/lib/types/dto/interior-tour"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"

export interface InteriorTour {
  id: string
  name: string
  categoryId: string
  categoryName: string
  photoUrls: string[]
  modelUrl?: string
  contact?: { name: string; phone: string }
}

export function toInteriorTour(dto: InteriorTourDto): InteriorTour {
  return {
    id: dto.id,
    name: dto.name,
    categoryId: dto.categoryId,
    categoryName: dto.categoryName,
    photoUrls: dto.photoFileIds.map((fileId) => getThumbnailUrl(fileId)),
    modelUrl: dto.modelFileId ? getThumbnailUrl(dto.modelFileId) : undefined,
    contact: dto.contactPhone
      ? { name: dto.contactName ?? "", phone: dto.contactPhone }
      : undefined,
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isInteriorTourId(id: string): boolean {
  return UUID_PATTERN.test(id)
}

export interface InteriorListView {
  tours: InteriorTour[]
  filters: InteriorTourCategoryDto[]
  empty: "all" | "category" | null
}

export function buildInteriorListView(
  tours: InteriorTour[] | null,
  categories: InteriorTourCategoryDto[] | null,
  categoryId: string | undefined
): InteriorListView {
  if (!tours || !categories || tours.length === 0) {
    return { tours: [], filters: [], empty: "all" }
  }

  const shown = categoryId
    ? tours.filter((item) => item.categoryId === categoryId)
    : tours

  return {
    tours: shown,
    filters: categories,
    empty: shown.length === 0 ? "category" : null,
  }
}
