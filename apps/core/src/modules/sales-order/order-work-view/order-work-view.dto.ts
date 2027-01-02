import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import type { CombinedAllocationTier } from '../../fulfillment/allocation-tier/combined-tier';
import type { AllocationTier } from '../../fulfillment/stock-allocation/allocate';
import type { CompositionSource } from '../../product-matching/line-composition/line-composition';
import {
  carrierEnum,
  matchingStatusEnum,
  matchingStrategyEnum,
  shipmentStatusEnum,
  waybillStatusEnum,
} from '../../inventory/schema/inventory.schema';

const TIERS = ['priority', 'normal', 'low', 'hold'];

export class OrderWorkViewRequestDto {
  @ApiProperty({ type: [String], description: '판매 주문 id 1~100개' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  salesOrderIds: string[];
}

export class OrderWorkViewMatchedSkuDto {
  @ApiProperty() skuId: string;
  @ApiProperty() skuCode: string;
  @ApiProperty() skuName: string;
  @ApiProperty() quantity: number;
}

export class OrderWorkViewCompositionDto {
  @ApiProperty() skuId: string;
  @ApiProperty() skuCode: string;
  @ApiProperty() skuName: string;
  @ApiProperty() qtyPerUnit: number;
}

export class OrderWorkViewItemDto extends OrderWorkViewCompositionDto {
  @ApiProperty({ type: Number, nullable: true, description: '출고주문 창고의 정상 재고. 창고가 없으면 null' })
  stockQty: number | null;
}

export class OrderWorkViewLineDto {
  @ApiProperty() salesOrderLineId: string;
  @ApiProperty({ description: '이 줄에서 취소된 판매 수량' }) canceledQty: number;
  @ApiProperty({ type: String, nullable: true }) matchingId: string | null;
  @ApiProperty({ enum: matchingStatusEnum.enumValues, nullable: true })
  matchingStatus: (typeof matchingStatusEnum.enumValues)[number] | null;
  @ApiProperty({ enum: matchingStrategyEnum.enumValues, nullable: true })
  matchingStrategy: (typeof matchingStrategyEnum.enumValues)[number] | null;
  @ApiProperty({ type: [OrderWorkViewMatchedSkuDto] }) matchedSkus: OrderWorkViewMatchedSkuDto[];
  @ApiProperty({ enum: ['matching', 'operator'], nullable: true }) compositionSource: CompositionSource | null;
  @ApiProperty({ type: [OrderWorkViewCompositionDto] }) composition: OrderWorkViewCompositionDto[];
  @ApiProperty({ type: [OrderWorkViewItemDto] }) items: OrderWorkViewItemDto[];
  @ApiProperty({ enum: [...TIERS, 'mixed'], nullable: true }) allocationTier: CombinedAllocationTier | null;
}

export class OrderWorkViewWaybillDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: String, nullable: true }) trackingNo: string | null;
  @ApiProperty({ enum: carrierEnum.enumValues }) carrier: (typeof carrierEnum.enumValues)[number];
  @ApiProperty({ enum: waybillStatusEnum.enumValues }) status: (typeof waybillStatusEnum.enumValues)[number];
}

export class OrderWorkViewBoxLineDto {
  @ApiProperty() shipmentLineId: string;
  @ApiProperty() lineVersion: number;
  @ApiProperty({ type: String, nullable: true }) salesOrderLineId: string | null;
  @ApiProperty() skuId: string;
  @ApiProperty() qty: number;
  @ApiProperty() reservedQty: number;
  @ApiProperty({ enum: TIERS }) allocationTier: AllocationTier;
}

export class OrderWorkViewBoxDto {
  @ApiProperty() shipmentId: string;
  @ApiProperty({ enum: shipmentStatusEnum.enumValues }) status: (typeof shipmentStatusEnum.enumValues)[number];
  @ApiProperty({ type: String, nullable: true, description: '현재 상자의 발송 시각' }) shippedAt: string | null;
  @ApiProperty() supplierBox: boolean;
  @ApiProperty({ type: String, nullable: true, description: '입점사 상자면 그 입점사 이름' }) supplierName: string | null;
  @ApiProperty({ type: String, nullable: true, description: '발송 보류 중이면 풀리는 시각. 무기한은 9999-12-31' })
  shipHoldUntil: string | null;
  @ApiProperty() manifestVersion: number;
  @ApiProperty({ description: '다른 주문의 라인도 든 상자(묶음)' }) otherOrders: boolean;
  @ApiProperty({ type: [String], description: '상자에 라인이 든 판매주문 전부. 이 주문 포함' }) orderIds: string[];
  @ApiProperty({ description: '상자 전체 수량. 묶은 다른 주문 몫까지' }) totalQty: number;
  @ApiProperty({ description: '활성 출고 배치 작업이 있음' }) inBatch: boolean;
  @ApiProperty({ type: OrderWorkViewWaybillDto, nullable: true }) waybill: OrderWorkViewWaybillDto | null;
  @ApiProperty({ type: String, nullable: true, description: '발송을 되돌릴 수 있는 출고 시도. 없으면 null' })
  dispatchAttemptId: string | null;
  @ApiProperty({ type: [OrderWorkViewBoxLineDto] }) lines: OrderWorkViewBoxLineDto[];
}

const CS_RECORD_TYPES = [
  'consult',
  'address',
  'order_edit',
  'product_change',
  'cancel_before',
  'cancel_after',
  'soldout',
  'return',
  'exchange',
  'waybill_change',
] as const;

export type OrderCsRecordType = (typeof CS_RECORD_TYPES)[number];

export class OrderCsRecordDto {
  @ApiProperty() key: string;
  @ApiProperty({ enum: CS_RECORD_TYPES }) type: OrderCsRecordType;
  @ApiProperty({ description: '처리 완료 여부' }) done: boolean;
  @ApiProperty({ type: String, nullable: true, description: '한 줄에만 걸린 기록이면 그 줄' })
  salesOrderLineId: string | null;
  @ApiProperty({ type: [String], nullable: true, description: '일부 상자에만 걸린 기록이면 그 상자들' })
  shipmentIds: string[] | null;
  @ApiProperty() at: string;
  @ApiProperty({ type: String, nullable: true, description: '처리자 id. 모르면 null' }) actorId: string | null;
  @ApiProperty({ type: String, nullable: true, description: '기록 내용. 송장변경이면 옛 번호 → 새 번호' })
  note?: string | null;
}

export class OrderUploadedWaybillDto {
  @ApiProperty({ description: '업로드 송장 id — 정정(무효·교체·옮기기) 대상' }) id: string;
  @ApiProperty({ enum: carrierEnum.enumValues }) carrier: (typeof carrierEnum.enumValues)[number];
  @ApiProperty() trackingNo: string;
  @ApiProperty({ type: String, nullable: true, description: '택배사 조회 화면 주소. 모르는 택배사면 null' })
  trackingUrl: string | null;
}

export class OrderWorkViewOrderDto {
  @ApiProperty() salesOrderId: string;
  @ApiProperty({ type: String, nullable: true, description: '수기 주문 판매처 이름' }) manualVendorName: string | null;
  @ApiProperty({ type: String, nullable: true }) fulfillmentOrderId: string | null;
  @ApiProperty({ type: String, nullable: true }) warehouseId: string | null;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ type: [OrderWorkViewLineDto] }) lines: OrderWorkViewLineDto[];
  @ApiProperty({ type: [OrderWorkViewBoxDto] }) boxes: OrderWorkViewBoxDto[];
  @ApiProperty({ type: [OrderCsRecordDto] }) csRecords: OrderCsRecordDto[];
  @ApiProperty({ type: [OrderUploadedWaybillDto], description: '송장번호 업로드로 올린 송장' })
  uploadedWaybills: OrderUploadedWaybillDto[];
}

export class OrderWorkViewResponseDto {
  @ApiProperty({ type: [OrderWorkViewOrderDto] }) orders: OrderWorkViewOrderDto[];
}
