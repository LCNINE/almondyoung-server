import {
  INTERIOR_TOUR_AREA_BANDS,
  type InteriorTourAreaBand,
  type InteriorTourCategoryDto,
  type InteriorTourDto,
} from "@/lib/types/dto/interior-tour"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"

export interface InteriorTour {
  id: string
  name: string
  categoryId: string
  categoryName: string
  areaBand: InteriorTourAreaBand | null
  photoUrls: string[]
  siteUrl?: string
  contact?: { name: string; phone: string }
  acceptsQuotes: boolean
}

export function toInteriorTour(dto: InteriorTourDto): InteriorTour {
  return {
    id: dto.id,
    name: dto.name,
    categoryId: dto.categoryId,
    categoryName: dto.categoryName,
    areaBand: dto.areaBand ?? null,
    photoUrls: dto.photoFileIds.map((fileId) => getThumbnailUrl(fileId)),
    siteUrl: dto.siteUrl ?? undefined,
    contact: dto.contactPhone
      ? { name: dto.contactName ?? "", phone: dto.contactPhone }
      : undefined,
    acceptsQuotes: Boolean(dto.acceptsQuotes && dto.contactPhone),
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isInteriorTourId(id: string): boolean {
  return UUID_PATTERN.test(id)
}

export function toAreaBand(
  value: string | undefined
): InteriorTourAreaBand | undefined {
  return INTERIOR_TOUR_AREA_BANDS.find((band) => band === value)
}

export interface InteriorListSelection {
  categoryId?: string
  areaBand?: InteriorTourAreaBand
}

export interface InteriorListView {
  tours: InteriorTour[]
  total: number
  categories: { id: string; name: string; count: number }[]
  areaBands: { id: InteriorTourAreaBand; count: number }[]
  empty: "all" | "filtered" | null
}

const EMPTY_VIEW: InteriorListView = {
  tours: [],
  total: 0,
  categories: [],
  areaBands: [],
  empty: "all",
}

// 업종 숫자는 고른 평수 안에서, 평수 숫자는 고른 업종 안에서 센다
export function buildInteriorListView(
  tours: InteriorTour[] | null,
  categories: InteriorTourCategoryDto[] | null,
  { categoryId, areaBand }: InteriorListSelection
): InteriorListView {
  if (!tours || !categories || tours.length === 0) {
    return EMPTY_VIEW
  }

  const inCategory = (item: InteriorTour) =>
    !categoryId || item.categoryId === categoryId
  const inArea = (item: InteriorTour) => !areaBand || item.areaBand === areaBand

  const shown = tours.filter((item) => inCategory(item) && inArea(item))

  return {
    tours: shown,
    total: tours.length,
    categories: categories.map((category) => ({
      id: category.id,
      name: category.name,
      count: tours.filter(
        (item) => item.categoryId === category.id && inArea(item)
      ).length,
    })),
    areaBands: INTERIOR_TOUR_AREA_BANDS.map((band) => ({
      id: band,
      count: tours.filter((item) => item.areaBand === band && inCategory(item))
        .length,
    })),
    empty: shown.length === 0 ? "filtered" : null,
  }
}
