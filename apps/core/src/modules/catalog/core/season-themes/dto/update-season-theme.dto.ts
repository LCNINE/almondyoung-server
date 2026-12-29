import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, ValidateIf } from 'class-validator';
import { seasonThemeIntensityEnum } from '../../../schema/catalog.schema';
import type { SeasonThemeIntensity } from '../../../schema/catalog.schema.types';
import { IsZonedDateTime } from './is-zoned-date-time.decorator';

/** 비울 수 없는 필드. 생략은 허용하되 null 은 검증에 걸린다. */
const Omittable = () => ValidateIf((_object, value) => value !== undefined);

export class UpdateSeasonThemeDto {
  @ApiProperty({ description: '효과의 양', required: false, enum: seasonThemeIntensityEnum.enumValues })
  @Omittable()
  @IsIn(seasonThemeIntensityEnum.enumValues)
  intensity?: SeasonThemeIntensity;

  @ApiProperty({ description: '게시 시작 일시(시간대 포함)', example: '2026-12-29T00:00:00+09:00', required: false })
  @Omittable()
  @IsZonedDateTime()
  displayStartAt?: string;

  @ApiProperty({ description: '게시 종료 일시(시간대 포함)', example: '2026-12-29T00:00:00+09:00', required: false })
  @Omittable()
  @IsZonedDateTime()
  displayEndAt?: string;

  @ApiProperty({ description: '활성화 여부', required: false })
  @Omittable()
  @IsBoolean()
  isActive?: boolean;
}
