import type { InteriorTourDto } from "@/lib/types/dto/interior-tour"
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
