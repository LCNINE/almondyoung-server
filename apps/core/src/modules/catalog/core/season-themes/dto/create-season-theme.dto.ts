import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsIn, IsOptional } from 'class-validator';
import { seasonThemeIntensityEnum, seasonThemeKindEnum } from '../../../schema/catalog.schema';
import type { SeasonThemeIntensity, SeasonThemeKind } from '../../../schema/catalog.schema.types';

export class CreateSeasonThemeDto {
  @ApiProperty({ description: '테마 종류', enum: seasonThemeKindEnum.enumValues })
  @IsIn(seasonThemeKindEnum.enumValues)
  kind: SeasonThemeKind;

  @ApiProperty({ description: '효과의 양', enum: seasonThemeIntensityEnum.enumValues })
  @IsIn(seasonThemeIntensityEnum.enumValues)
  intensity: SeasonThemeIntensity;

  @ApiProperty({ description: '게시 시작 일시' })
  @IsDateString()
  displayStartAt: string;

  @ApiProperty({ description: '게시 종료 일시' })
  @IsDateString()
  displayEndAt: string;

  @ApiProperty({ description: '활성화 여부', default: true, required: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
