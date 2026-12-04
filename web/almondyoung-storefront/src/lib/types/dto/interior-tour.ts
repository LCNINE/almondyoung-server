export interface InteriorTourDto {
  id: string
  name: string
  categoryId: string
  categoryName: string
  photoFileIds: string[]
  modelFileId: string | null
  contactName: string | null
  contactPhone: string | null
}

export interface InteriorTourCategoryDto {
  id: string
  name: string
  sortOrder: number
  tourCount: number
}
