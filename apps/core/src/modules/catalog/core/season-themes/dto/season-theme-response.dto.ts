import { ApiProperty } from '@nestjs/swagger';
import { seasonThemeIntensityEnum, seasonThemeKindEnum } from '../../../schema/catalog.schema';
import type { SeasonThemeIntensity, SeasonThemeKind } from '../../../schema/catalog.schema.types';

/** 스토어프론트가 받는 모양. 효과를 그리는 데 필요한 값만 내보낸다. */
export class SeasonThemePublicDto {
  @ApiProperty({ description: '테마 ID' })
  id: string;

  @ApiProperty({ description: '테마 종류', enum: seasonThemeKindEnum.enumValues })
  kind: SeasonThemeKind;

  @ApiProperty({ description: '효과의 양', enum: seasonThemeIntensityEnum.enumValues })
  intensity: SeasonThemeIntensity;

  @ApiProperty({ description: '게시 종료 일시 (ISO 8601). 캐시된 응답이라도 화면이 제때 끄도록 함께 준다' })
  displayEndAt: string;
}

export class SeasonThemeResponseDto extends SeasonThemePublicDto {
  @ApiProperty({ description: '게시 시작 일시 (ISO 8601)' })
  displayStartAt: string;

  @ApiProperty({ description: '활성화 여부' })
  isActive: boolean;

  @ApiProperty({ description: '생성 시간 (ISO 8601)' })
  createdAt: string;

  @ApiProperty({ description: '수정 시간 (ISO 8601)' })
  updatedAt: string;
}
