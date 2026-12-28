import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, Matches, IsEnum, IsOptional, IsUUID } from 'class-validator';
import { ProductSellableQuantityReason } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.calculator';

export class BatchVariantMatchingsRequestDto {
  @ApiProperty({
    description: '조회할 variant ID 목록. 응답은 입력 순서와 중복을 보존합니다.',
    type: [String],
    maxItems: 500,
  })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  variantIds: string[];
}

export class UpdateVariantStockPolicyDto {
  @ApiProperty({ description: '입고 전 판매 허용 정책', required: false })
  @IsOptional()
  @IsBoolean()
  preStockSellable?: boolean;

  @ApiProperty({ description: '재고 0이어도 항상 판매 가능 정책', required: false })
  @IsOptional()
  @IsBoolean()
  alwaysSellableZeroStock?: boolean;

  @ApiProperty({
    description: '수동 판매 가능 상태 override',
    required: false,
    nullable: true,
    enum: ['manual_out_of_stock', 'coming_soon'],
  })
  @IsOptional()
  @IsEnum(['manual_out_of_stock', 'coming_soon'])
  availabilityOverride?: 'manual_out_of_stock' | 'coming_soon' | null;

  // 전역 ValidationPipe 가 whitelist: true 라 여기 선언이 없으면 body 에서 통째로 잘려나간다.
  // MatchingPolicyDto 에는 있는데 이쪽에만 없어서 stock-policy 경로로 저장한 출시일이
  // 조용히 null 로 떨어졌다.
  @ApiProperty({
    description: '출시예정 안내에 띄울 날짜 (YYYY-MM-DD). 표시 전용 — 판매를 여는 건 입고다 (ADR-0028).',
    required: false,
    nullable: true,
    example: '2026-08-10',
  })
  @IsOptional()
  @IsDateString()
  comingSoonDate?: string | null;

  @ApiProperty({
    description: '수동 재입고 예정일 (YYYY-MM-DD). 비우면 발주 예정일을 자동 적용',
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  restockDate?: string | null;

  @ApiProperty({ description: '수동 재입고일이 대략적인 일정인지', required: false })
  @IsOptional()
  @IsBoolean()
  restockApproximate?: boolean;

  @ApiProperty({ description: '단종 예정 표시. 표시 전용이라 판매·발주는 바뀌지 않는다', required: false })
  @IsOptional()
  @IsBoolean()
  discontinuing?: boolean;
}

export class VariantStockPolicyDto {
  @ApiProperty({ description: '입고 전 판매 허용 정책' })
  preStockSellable: boolean;

  @ApiProperty({ description: '재고 0이어도 항상 판매 가능 정책' })
  alwaysSellableZeroStock: boolean;

  @ApiProperty({
    description: '수동 판매 가능 상태 override',
    nullable: true,
    enum: ['manual_out_of_stock', 'coming_soon'],
  })
  availabilityOverride: 'manual_out_of_stock' | 'coming_soon' | null;

  @ApiProperty({ description: '출시예정 안내에 띄울 날짜 (YYYY-MM-DD). 표시 전용', nullable: true })
  comingSoonDate: string | null;

  @ApiProperty({ description: '수동 재입고 예정일. 비우면 발주 예정일 자동 적용', nullable: true })
  restockDate?: string | null;

  @ApiProperty({ description: '수동 재입고일의 대략적인 일정 여부' })
  restockApproximate?: boolean;

  @ApiProperty({ description: '단종 예정 표시 (표시 전용)' })
  discontinuing?: boolean;
}

export class ProductSellableQuantityProjectionComponentDto {
  @ApiProperty({ description: 'SKU ID' })
  skuId: string;

  @ApiProperty({ description: '판매상품 variant 1개에 필요한 SKU 구성 수량' })
  requiredQuantity: number;

  @ApiProperty({ description: '전체 창고 기준 SKU available quantity 합계' })
  availableQuantity: number;

  @ApiProperty({ description: '이 SKU 컴포넌트만 놓고 만들 수 있는 판매상품 수량' })
  componentSellableQuantity: number;
}

export class ProductSellableQuantityProjectionViewDto {
  @ApiProperty({ description: 'Core catalog variant ID' })
  variantId: string;

  @ApiProperty({ description: 'Active product master ID', nullable: true })
  masterId: string | null;

  @ApiProperty({ description: 'Active product master version ID', nullable: true })
  versionId: string | null;

  @ApiProperty({ description: 'Product matching ID', nullable: true })
  matchingId: string | null;

  @ApiProperty({ description: '정책 반영 후 판매채널에 공유할 판매가능수량' })
  sellableQuantity: number;

  @ApiProperty({ description: 'SKU available quantity와 구성 수량만으로 계산한 재고 제한 수량' })
  stockBoundQuantity: number;

  @ApiProperty({ description: '현재 판매 가능한지 여부' })
  isSellable: boolean;

  @ApiProperty({ description: '판매가능수량 결정 사유' })
  reason: ProductSellableQuantityReason;

  @ApiProperty({ description: '입고 전 판매 허용 정책' })
  preStockSellable: boolean;

  @ApiProperty({ description: '재고 0이어도 항상 판매 가능 정책' })
  alwaysSellableZeroStock: boolean;

  @ApiProperty({
    description: '수동 판매 가능 상태 override',
    nullable: true,
    enum: ['manual_out_of_stock', 'coming_soon'],
  })
  availabilityOverride: 'manual_out_of_stock' | 'coming_soon' | null;

  @ApiProperty({ description: '출시예정 안내에 띄울 날짜 (YYYY-MM-DD). 표시 전용', nullable: true })
  comingSoonDate: string | null;

  @ApiProperty({ description: '고객에게 표시할 재입고 예정일', nullable: true })
  inboundDate?: string | null;

  @ApiProperty({ description: '재입고 일정이 대략적인지' })
  inboundApproximate?: boolean;

  @ApiProperty({ description: '단종 예정 표시 (표시 전용)' })
  discontinuing: boolean;

  @ApiProperty({ description: '재입고일 출처', nullable: true, enum: ['manual', 'purchase_order', 'inbound_shipment'] })
  inboundSource?: 'manual' | 'purchase_order' | 'inbound_shipment' | null;

  @ApiProperty({ description: '계산 시각' })
  calculatedAt: string;

  @ApiProperty({ type: [ProductSellableQuantityProjectionComponentDto] })
  components: ProductSellableQuantityProjectionComponentDto[];
}

export class VariantMatchingBatchItemDto {
  @ApiProperty({ description: '요청한 variant ID' })
  variantId: string;

  @ApiProperty({ description: 'variant 존재 여부' })
  exists: boolean;

  @ApiProperty({ description: '운영 매칭 정보', nullable: true })
  matching: Record<string, unknown> | null;

  @ApiProperty({
    description: '판매 정책 행이 저장돼 있는지. 없으면 stockPolicy 는 매칭 값이나 기본값이다',
    required: false,
  })
  hasPolicy?: boolean;

  @ApiProperty({ type: VariantStockPolicyDto })
  stockPolicy: VariantStockPolicyDto;

  @ApiProperty({ type: ProductSellableQuantityProjectionViewDto, nullable: true })
  projection: ProductSellableQuantityProjectionViewDto | null;
}

export class CreatedStockDto {
  @ApiProperty({ description: '요청에 적은 variant ID' })
  variantId: string;

  @ApiProperty({ description: '새로 만든 재고 ID' })
  skuId: string;

  @ApiProperty({ description: '새로 만든 재고 이름' })
  skuName: string;

  @ApiProperty({ description: '새로 만든 재고 코드' })
  skuCode: string;
}

export class VariantMatchingBatchResponseDto {
  @ApiProperty({ type: [VariantMatchingBatchItemDto] })
  data: VariantMatchingBatchItemDto[];

  @ApiProperty({
    description: 'newStocks 로 만든 재고. 요청에 newStocks 가 있을 때만 온다',
    type: [CreatedStockDto],
    required: false,
  })
  createdStocks?: CreatedStockDto[];
}
