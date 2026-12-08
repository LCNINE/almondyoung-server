import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  INTERIOR_TOUR_AREA_BANDS,
  INTERIOR_TOUR_NAME_MAX,
  INTERIOR_TOUR_PHOTO_MAX,
  INTERIOR_TOUR_PHOTO_MIN,
  INTERIOR_TOUR_SITE_MAX_BYTES,
  INTERIOR_TOUR_SITE_URL_MAX,
  type InteriorTourAreaBand,
} from '../interior-tour.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateInteriorTourDto {
  @ApiProperty({ description: '매장 이름', maxLength: INTERIOR_TOUR_NAME_MAX })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(INTERIOR_TOUR_NAME_MAX)
  name: string;

  @ApiProperty({ description: '업종 ID' })
  @IsUUID()
  categoryId: string;

  @ApiProperty({
    description: '사진 파일 ID 목록. 첫 번째가 대표 사진이다.',
    type: [String],
    minItems: INTERIOR_TOUR_PHOTO_MIN,
    maxItems: INTERIOR_TOUR_PHOTO_MAX,
  })
  @IsArray()
  @ArrayMinSize(INTERIOR_TOUR_PHOTO_MIN)
  @ArrayMaxSize(INTERIOR_TOUR_PHOTO_MAX)
  @IsUUID('all', { each: true })
  photoFileIds: string[];

  @ApiProperty({
    description: '투어 사이트 index.html 주소. 우리 저장소 주소만 받는다.',
    required: false,
    nullable: true,
    type: String,
    maxLength: INTERIOR_TOUR_SITE_URL_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(INTERIOR_TOUR_SITE_URL_MAX)
  siteUrl?: string | null;

  @ApiProperty({ description: '투어 사이트 zip 파일 이름', required: false, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  siteFileName?: string | null;

  @ApiProperty({
    description: '투어 사이트 용량(바이트)',
    required: false,
    nullable: true,
    type: Number,
    maximum: INTERIOR_TOUR_SITE_MAX_BYTES,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INTERIOR_TOUR_SITE_MAX_BYTES)
  siteSizeBytes?: number | null;

  @ApiProperty({
    description: '상담 연락처 ID. null 이면 전화 상담 버튼이 없다.',
    required: false,
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsUUID()
  contactId?: string | null;

  @ApiProperty({
    description: '평수 구간. null 이면 스토어프론트 평수 필터에서 빠진다.',
    required: false,
    nullable: true,
    enum: INTERIOR_TOUR_AREA_BANDS,
  })
  @IsOptional()
  @IsIn(INTERIOR_TOUR_AREA_BANDS)
  areaBand?: InteriorTourAreaBand | null;

  @ApiProperty({ description: '공개 여부', required: false, default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}
