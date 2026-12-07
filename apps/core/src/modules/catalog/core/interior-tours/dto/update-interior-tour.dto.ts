import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { INTERIOR_TOUR_NAME_MAX, INTERIOR_TOUR_PHOTO_MAX, INTERIOR_TOUR_PHOTO_MIN } from '../interior-tour.constants';
import { CreateInteriorTourDto } from './create-interior-tour.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

const WhenSent = () => ValidateIf((_object, value) => value !== undefined);

const NOT_NULL_FIELDS = ['name', 'categoryId', 'photoFileIds', 'isPublished'] as const;

export class UpdateInteriorTourDto extends PartialType(OmitType(CreateInteriorTourDto, NOT_NULL_FIELDS)) {
  @ApiProperty({ description: '매장 이름', required: false, maxLength: INTERIOR_TOUR_NAME_MAX })
  @WhenSent()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(INTERIOR_TOUR_NAME_MAX)
  name?: string;

  @ApiProperty({ description: '업종 ID', required: false })
  @WhenSent()
  @IsUUID()
  categoryId?: string;

  @ApiProperty({ description: '사진 파일 ID 목록. 첫 번째가 대표 사진이다.', required: false, type: [String] })
  @WhenSent()
  @IsArray()
  @ArrayMinSize(INTERIOR_TOUR_PHOTO_MIN)
  @ArrayMaxSize(INTERIOR_TOUR_PHOTO_MAX)
  @IsUUID('all', { each: true })
  photoFileIds?: string[];

  @ApiProperty({ description: '공개 여부', required: false })
  @WhenSent()
  @IsBoolean()
  isPublished?: boolean;
}
