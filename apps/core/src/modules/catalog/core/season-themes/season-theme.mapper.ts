import { DateMapper } from '../../common/mappers';
import { SeasonThemeEntity } from '../../schema/catalog.schema.types';
import { SeasonThemePublicDto, SeasonThemeResponseDto } from './dto';

export class SeasonThemeMapper {
  static toPublicDto(entity: SeasonThemeEntity): SeasonThemePublicDto {
    return {
      id: entity.id,
      kind: entity.kind,
      intensity: entity.intensity,
      displayEndAt: DateMapper.toNotNullString(entity.displayEndAt),
    };
  }

  static toDto(entity: SeasonThemeEntity): SeasonThemeResponseDto {
    return {
      ...SeasonThemeMapper.toPublicDto(entity),
      displayStartAt: DateMapper.toNotNullString(entity.displayStartAt),
      isActive: entity.isActive,
      createdAt: DateMapper.toNotNullString(entity.createdAt),
      updatedAt: DateMapper.toNotNullString(entity.updatedAt),
    };
  }
}
