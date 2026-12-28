import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsUUID,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { NewStockSkuDto } from '../../inventory/sku-catalog/dto/create-sku.dto';
import { HeldStockLinkDto, HeldStockPolicyDto } from './held-stock-change.dto';
import { MatchingLinkInputDto } from './matching-link-input.dto';
import { UpsertMatchingDto } from './upsert-matching.dto';

const BULK_MATCHING_LIMIT = 500;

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

  @ApiProperty({
    description:
      '화면이 마지막으로 읽은 재고 연결. 지금 연결이 이것과도 links 와도 다르면 409 와 지금 연결·판매 정책을 돌려주고 아무것도 저장하지 않는다. 생략하면 확인하지 않는다',
    type: [HeldStockLinkDto],
    required: false,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HeldStockLinkDto)
  expectedLinks?: HeldStockLinkDto[];

  @ApiProperty({
    description:
      '화면이 마지막으로 읽은 판매 정책 값. 지금 값이 이것과도 policy 와도 다르면 expectedLinks 와 똑같이 거절한다. 생략하면 확인하지 않는다',
    type: HeldStockPolicyDto,
    required: false,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => HeldStockPolicyDto)
  expectedPolicy?: HeldStockPolicyDto;

  @ApiProperty({ description: 'true 면 이미 판매 중인 버전에 들어간 옵션일 때 409', required: false })
  @IsOptional()
  @IsBoolean()
  expectNotLive?: boolean;

  @ApiProperty({
    description: 'true 면 links 가 비었고 매칭이 없을 때 연결 없는 매칭을 만들어 이전 버전의 연결을 물려받지 않게 한다',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  keepUnlinked?: boolean;
}

export class NewStockItemDto {
  @ApiProperty({ description: '만든 재고를 돌려받을 때 짝지을 variant ID. 연결하지 않는다' })
  @IsUUID()
  variantId: string;

  @ApiProperty({ description: '새로 만들 재고. inventory.master.write 권한이 필요하다', type: NewStockSkuDto })
  @IsObject()
  @ValidateNested()
  @Type(() => NewStockSkuDto)
  newSku: NewStockSkuDto;
}

function countOf(holder: object, key: 'items' | 'newStocks'): number {
  const value: unknown = Reflect.get(holder, key);

  return Array.isArray(value) ? value.length : 0;
}

@ValidatorConstraint({ name: 'bulkMatchingSize', async: false })
export class BulkMatchingSizeConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const total = countOf(args.object, 'items') + countOf(args.object, 'newStocks');

    return total >= 1 && total <= BULK_MATCHING_LIMIT;
  }

  defaultMessage(): string {
    return `items 와 newStocks 는 합쳐서 1개 이상 ${BULK_MATCHING_LIMIT}개 이하여야 합니다.`;
  }
}

export class BulkUpsertMatchingDto {
  @ApiProperty({
    type: [BulkUpsertMatchingItemDto],
    description: 'newStocks 와 합쳐 1개 이상 500개 이하',
    maxItems: BULK_MATCHING_LIMIT,
  })
  @IsArray()
  @Validate(BulkMatchingSizeConstraint)
  @ArrayUnique((item: BulkUpsertMatchingItemDto | null) => String(item?.variantId).toLowerCase())
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => BulkUpsertMatchingItemDto)
  items: BulkUpsertMatchingItemDto[];

  @ApiProperty({
    type: [NewStockItemDto],
    description: '연결하지 않고 재고만 만든다. items 와 한 트랜잭션이고 만든 재고는 응답의 createdStocks 로 돌려준다',
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique((entry: NewStockItemDto | null) => String(entry?.variantId).toLowerCase())
  @ArrayUnique((entry: NewStockItemDto | null) => (entry?.newSku?.id ? String(entry.newSku.id).toLowerCase() : entry))
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => NewStockItemDto)
  newStocks?: NewStockItemDto[];
}
