import { ApiProperty, IntersectionType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import type { AllocationTier } from '../stock-allocation/allocate';
import type { CombinedAllocationTier } from '../allocation-tier/combined-tier';
import { ShipmentCommandReasonDto } from './shipment-planning.dto';

export const ALLOCATION_TIERS: readonly AllocationTier[] = ['priority', 'normal', 'low', 'hold'];

/** 순위를 바꿀 대상 — 주문 전체 또는 주문 라인들 가운데 정확히 하나. 주문 라인은 세트면 그 라인의 항목 전부로 넓힌다. */
export class AllocationTierTargetDto {
  @ApiProperty({ required: false, description: '출고주문 전체 — 살아 있는 항목 전부' })
  @IsOptional()
  @IsUUID()
  fulfillmentOrderId?: string;

  @ApiProperty({
    required: false,
    type: [String],
    description: '또는 출고주문 항목들 — 같은 주문 라인(sales_order_line_id)의 항목까지 넓힌다',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  fulfillmentOrderItemIds?: string[];

  @ApiProperty({ enum: ALLOCATION_TIERS })
  @IsIn(ALLOCATION_TIERS)
  tier: AllocationTier;
}

export class ChangeAllocationTierDto extends IntersectionType(AllocationTierTargetDto, ShipmentCommandReasonDto) {
  @ApiProperty({ description: '미리보기의 token' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  previewToken: string;
}

/** 재고를 얻거나 잃는 상자 줄 하나 */
export class AllocationTierLineDto {
  @ApiProperty() orderNo: string;
  @ApiProperty() skuName: string;
  @ApiProperty() fromQty: number;
  @ApiProperty() toQty: number;
  @ApiProperty({ description: '바꾸기 전에 그 상자가 다 받아 나갈 수 있었나' }) readyBefore: boolean;
  @ApiProperty({ description: '바꾼 뒤 그 상자가 다 받아 나갈 수 있나' }) readyAfter: boolean;
}

export class AllocationTierUnaffectedDto {
  @ApiProperty() orderNo: string;
  @ApiProperty({
    enum: ['in_progress', 'handed_over', 'no_draft_line'],
    description:
      '작업에 들어간 상자 · 셀메이트에 넘긴 주문 · 재고를 기다리는 줄이 없음 — 순위만 바뀌고 재고는 그대로다',
  })
  reason: 'in_progress' | 'handed_over' | 'no_draft_line';
}

export class AllocationTierPreviewDto {
  @ApiProperty({ enum: ALLOCATION_TIERS }) tier: AllocationTier;
  @ApiProperty({
    enum: [...ALLOCATION_TIERS, 'mixed'],
    nullable: true,
    description: '바뀌는 항목의 지금 순위. 갈리면 mixed, 바뀌는 항목이 없으면 null',
  })
  from: CombinedAllocationTier | null;
  @ApiProperty({ type: [String], description: '순위를 바꾸는 주문' }) orderNos: string[];
  @ApiProperty({ description: '이 미리보기 그대로 적용할 때 보내는 값' }) token: string;
  @ApiProperty({
    description: '대상 항목이 모두 이미 그 순위다 — 적용해도 바뀌는 것이 없다(gains·losses 는 빈 배열)',
  })
  nothingToChange: boolean;
  @ApiProperty({ type: [AllocationTierLineDto], description: '재고를 받는 줄' }) gains: AllocationTierLineDto[];
  @ApiProperty({ type: [AllocationTierLineDto], description: '재고를 내주는 줄' }) losses: AllocationTierLineDto[];
  @ApiProperty({ type: [AllocationTierUnaffectedDto] }) unaffected: AllocationTierUnaffectedDto[];
  @ApiProperty({
    enum: ['allocation_excluded', 'handed_over', 'supplier_box'],
    nullable: true,
    description: '순위를 바꿀 수 없는 까닭 — 배정 제외 · 셀메이트에 넘긴 주문 · 입점사 상자. 있으면 적용은 409',
  })
  blocked: 'allocation_excluded' | 'handed_over' | 'supplier_box' | null;
}

export class AllocationTierResultDto {
  @ApiProperty({ nullable: true, description: '순위 변경 기록 id — 바뀐 항목이 없으면 null(기록을 남기지 않는다)' })
  changeId: string | null;
  @ApiProperty({ description: '순위가 바뀐 출고주문 항목 수' }) changedItems: number;
  @ApiProperty({ type: [AllocationTierLineDto] }) gains: AllocationTierLineDto[];
  @ApiProperty({ type: [AllocationTierLineDto] }) losses: AllocationTierLineDto[];
}
