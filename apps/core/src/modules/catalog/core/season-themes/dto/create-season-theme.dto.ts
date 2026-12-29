import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, ValidateIf } from 'class-validator';
import { seasonThemeIntensityEnum, seasonThemeKindEnum } from '../../../schema/catalog.schema';
import type { SeasonThemeIntensity, SeasonThemeKind } from '../../../schema/catalog.schema.types';
import { IsZonedDateTime } from './is-zoned-date-time.decorator';

export class CreateSeasonThemeDto {
  @ApiProperty({ description: '테마 종류', enum: seasonThemeKindEnum.enumValues })
  @IsIn(seasonThemeKindEnum.enumValues)
  kind: SeasonThemeKind;

  @ApiProperty({ description: '효과의 양', enum: seasonThemeIntensityEnum.enumValues })
  @IsIn(seasonThemeIntensityEnum.enumValues)
  intensity: SeasonThemeIntensity;

  @ApiProperty({ description: '게시 시작 일시(시간대 포함)', example: '2026-12-29T00:00:00+09:00' })
  @IsZonedDateTime()
  displayStartAt: string;

  @ApiProperty({ description: '게시 종료 일시(시간대 포함)', example: '2026-12-29T00:00:00+09:00' })
  @IsZonedDateTime()
  displayEndAt: string;

  @ApiProperty({ description: '활성화 여부', default: true, required: false })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}
