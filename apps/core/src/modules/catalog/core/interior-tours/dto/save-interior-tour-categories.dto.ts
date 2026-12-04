import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { INTERIOR_TOUR_CATEGORY_NAME_MAX } from '../interior-tour.constants';

export class InteriorTourCategoryItemDto {
  @ApiProperty({ description: '기존 업종 ID. 새 업종이면 생략한다.', required: false })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({ description: '업종 이름', maxLength: INTERIOR_TOUR_CATEGORY_NAME_MAX })
  @IsString()
  @MaxLength(INTERIOR_TOUR_CATEGORY_NAME_MAX)
  name: string;
}

export class SaveInteriorTourCategoriesDto {
  @ApiProperty({ description: '화면에 보이는 순서대로 나열한 전체 업종', type: [InteriorTourCategoryItemDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => InteriorTourCategoryItemDto)
  items: InteriorTourCategoryItemDto[];

  @ApiProperty({ description: '클라이언트가 불러온 업종 ID 전체. 그 사이 목록이 바뀌었으면 409.', type: [String] })
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  knownIds: string[];
}
