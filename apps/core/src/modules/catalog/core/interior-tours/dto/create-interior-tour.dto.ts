import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  INTERIOR_TOUR_CONTACT_NAME_MAX,
  INTERIOR_TOUR_CONTACT_PHONE_PATTERN,
  INTERIOR_TOUR_MODEL_MAX_BYTES,
  INTERIOR_TOUR_NAME_MAX,
  INTERIOR_TOUR_PHOTO_MAX,
  INTERIOR_TOUR_PHOTO_MIN,
} from '../interior-tour.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

const NotEmptyString = () => ValidateIf((_object, value) => value !== null && value !== undefined && value !== '');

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

  @ApiProperty({ description: '3D 모델(GLB) 파일 ID', required: false, nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  modelFileId?: string | null;

  @ApiProperty({ description: '3D 모델 파일 이름', required: false, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  modelFileName?: string | null;

  @ApiProperty({
    description: '3D 모델 용량(바이트)',
    required: false,
    nullable: true,
    type: Number,
    maximum: INTERIOR_TOUR_MODEL_MAX_BYTES,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INTERIOR_TOUR_MODEL_MAX_BYTES)
  modelSizeBytes?: number | null;

  @ApiProperty({ description: '상담 담당자 이름', required: false, nullable: true, type: String })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(INTERIOR_TOUR_CONTACT_NAME_MAX)
  contactName?: string | null;

  @ApiProperty({
    description: '상담 전화번호',
    required: false,
    nullable: true,
    type: String,
    example: '010-0000-0000',
  })
  @IsOptional()
  @NotEmptyString()
  @Matches(INTERIOR_TOUR_CONTACT_PHONE_PATTERN, { message: '상담 전화번호 형식이 올바르지 않습니다.' })
  contactPhone?: string | null;

  @ApiProperty({ description: '공개 여부', required: false, default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}
