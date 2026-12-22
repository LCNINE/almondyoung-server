import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { MatchingLinkInputDto } from './matching-link-input.dto';
import { UpsertMatchingDto } from './upsert-matching.dto';

export class BulkUpsertMatchingItemDto extends OmitType(UpsertMatchingDto, ['links'] as const) {
  @ApiProperty({
    description: '매칭 링크 목록. 생략할 수 없고 빈 배열이면 연결을 지운다',
    type: [MatchingLinkInputDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MatchingLinkInputDto)
  links: MatchingLinkInputDto[];

  @ApiProperty({ description: 'Variant ID' })
  @IsUUID()
  variantId: string;

  @ApiProperty({ description: 'true 면 이미 재고가 연결된 옵션일 때 409', required: false })
  @IsOptional()
  @IsBoolean()
  expectUnlinked?: boolean;
}

export class BulkUpsertMatchingDto {
  @ApiProperty({ type: [BulkUpsertMatchingItemDto], minItems: 1, maxItems: 500 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique((item: BulkUpsertMatchingItemDto | null) => String(item?.variantId).toLowerCase())
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => BulkUpsertMatchingItemDto)
  items: BulkUpsertMatchingItemDto[];
}
