import { ApiProperty } from '@nestjs/swagger';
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
import { UpsertMatchingDto } from './upsert-matching.dto';

export class BulkUpsertMatchingItemDto extends UpsertMatchingDto {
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
