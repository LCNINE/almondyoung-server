import { DateMapper } from '../../../common/mappers';
import { InteriorTourCategoryResponseDto, InteriorTourResponseDto } from '../dto';
import type { InteriorTourCategoryRow, InteriorTourRow } from '../interior-tour.reader';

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
      contactName: row.contactName,
      contactPhone: row.contactPhone,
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
}
