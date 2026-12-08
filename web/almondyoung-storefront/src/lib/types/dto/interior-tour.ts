export interface InteriorTourDto {
  id: string
  name: string
  categoryId: string
  categoryName: string
  photoFileIds: string[]
  siteUrl: string | null
  siteFileName: string | null
  siteSizeBytes: number | null
  contactName: string | null
  contactPhone: string | null
  areaBand: InteriorTourAreaBand | null
}

export const INTERIOR_TOUR_AREA_BANDS = [
  "UP_TO_10",
  "11_15",
  "16_20",
  "21_25",
  "26_30",
  "OVER_30",
] as const

export type InteriorTourAreaBand = (typeof INTERIOR_TOUR_AREA_BANDS)[number]

export interface InteriorTourCategoryDto {
  id: string
  name: string
  sortOrder: number
  tourCount: number
}
