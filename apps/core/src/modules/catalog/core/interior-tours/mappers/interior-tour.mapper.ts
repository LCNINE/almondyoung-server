import { DateMapper } from '../../../common/mappers';
import { InteriorTourCategoryResponseDto, InteriorTourContactResponseDto, InteriorTourResponseDto } from '../dto';
import { INTERIOR_TOUR_AREA_BANDS, type InteriorTourAreaBand } from '../interior-tour.constants';
import type { InteriorTourCategoryRow, InteriorTourContactRow, InteriorTourRow } from '../interior-tour.reader';

export class InteriorTourMapper {
  static toDto(row: InteriorTourRow): InteriorTourResponseDto {
    return {
      id: row.id,
      name: row.name,
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      photoFileIds: row.photoFileIds,
      modelFileId: row.modelFileId,
      modelFileName: row.modelFileName,
      modelSizeBytes: row.modelSizeBytes,
      contactId: row.contactId,
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      areaBand: toAreaBand(row.areaBand),
      isPublished: row.isPublished,
      sortOrder: row.sortOrder,
      updatedAt: DateMapper.toNotNullString(row.updatedAt),
    };
  }

  static toDtoArray(rows: InteriorTourRow[]): InteriorTourResponseDto[] {
    return rows.map((row) => this.toDto(row));
  }

  static categoryToDtoArray(rows: InteriorTourCategoryRow[]): InteriorTourCategoryResponseDto[] {
    return rows.map((row) => ({ id: row.id, name: row.name, sortOrder: row.sortOrder, tourCount: row.tourCount }));
  }

  static contactToDtoArray(rows: InteriorTourContactRow[]): InteriorTourContactResponseDto[] {
    return rows.map((row) => ({ id: row.id, name: row.name, phone: row.phone, tourCount: row.tourCount }));
  }
}

function toAreaBand(value: string | null): InteriorTourAreaBand | null {
  return INTERIOR_TOUR_AREA_BANDS.find((band) => band === value) ?? null;
}
