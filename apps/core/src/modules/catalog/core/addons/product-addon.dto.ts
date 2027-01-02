import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, IsUUID, ValidateNested } from 'class-validator';

export type ProductAddonInput = { masterId: string; variantId: string; label: string | null };

export class ProductAddonInputDto implements ProductAddonInput {
  @ApiProperty({ description: '추가 상품으로 연결할 상품(마스터) id' })
  @IsUUID()
  masterId: string;

  @ApiProperty({ description: '연결할 품목(variant) id. 그 상품의 활성 버전에 있어야 한다' })
  @IsUUID()
  variantId: string;

  @ApiProperty({ required: false, nullable: true, description: '고객에게 보일 이름. 비우면 상품명과 옵션명을 쓴다' })
  @IsOptional()
  @IsString()
  label: string | null;
}

export class ReplaceProductAddonsDto {
  @ApiProperty({ type: [ProductAddonInputDto], description: '배열 순서가 표시 순서가 된다. 빈 배열이면 연결을 모두 지운다' })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAddonInputDto)
  addons: ProductAddonInputDto[];
}

export class ProductAddonViewDto {
  @ApiProperty()
  masterId: string;

  @ApiProperty()
  variantId: string;

  @ApiProperty({ nullable: true })
  label: string | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  productName: string;

  @ApiProperty({ description: '품목 이름(옵션 표시). 없으면 빈 문자열' })
  optionText: string;

  @ApiProperty({ nullable: true, description: '연결 품목의 판매가. 계산 전이면 null' })
  price: number | null;

  @ApiProperty({ nullable: true, description: '판매 가능 수량. null 이면 항상 판매(재고 제한 없음)' })
  sellableQuantity: number | null;

  @ApiProperty({ nullable: true, description: '대표 이미지 파일 id. 대표 이미지가 없거나 활성 버전이 없으면 null' })
  thumbnail: string | null;

  @ApiProperty({ description: '추가 상품 전용 여부. 활성 버전이 없으면 false' })
  isAddonOnly: boolean;
}

export type ProductAddonView = ProductAddonViewDto;

export type ProductAddonRecommendationReason = 'co_ordered' | 'same_category';

export class ProductAddonRecommendationDto {
  @ApiProperty()
  masterId: string;

  @ApiProperty()
  variantId: string;

  @ApiProperty()
  productName: string;

  @ApiProperty({ description: '품목 이름(옵션 표시). 없으면 빈 문자열' })
  optionText: string;

  @ApiProperty({ nullable: true, description: '품목의 판매가. 계산 전이면 null' })
  price: number | null;

  @ApiProperty({ nullable: true, description: '대표 이미지 파일 id. 없으면 null' })
  thumbnail: string | null;

  @ApiProperty({ description: '추가 상품 전용 여부' })
  isAddonOnly: boolean;

  @ApiProperty({
    enum: ['co_ordered', 'same_category'],
    description: 'co_ordered 는 본품과 함께 주문된 품목, same_category 는 본품의 주 카테고리에 속한 품목',
  })
  reason: ProductAddonRecommendationReason;

  @ApiProperty({ nullable: true, description: '본품과 함께 주문된 주문 수. same_category 면 null' })
  coOrderCount: number | null;
}
