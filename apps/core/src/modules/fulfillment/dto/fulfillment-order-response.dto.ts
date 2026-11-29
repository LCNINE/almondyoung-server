import { ApiProperty } from '@nestjs/swagger';

export class FulfillmentOrderItemDto {
  @ApiProperty({ description: 'Fulfillment Order Item ID' })
  id: string;

  @ApiProperty({ description: 'Fulfillment Order ID', required: false })
  fulfillmentOrderId?: string;

  @ApiProperty({ description: 'SKU ID' })
  skuId: string;

  @ApiProperty({ description: 'SKU 코드' })
  skuCode: string;

  @ApiProperty({ description: 'SKU 명' })
  skuName: string;

  @ApiProperty({ description: '요청 수량' })
  qty: number;

  @ApiProperty({ description: '예약 수량' })
  reservedQty: number;

  @ApiProperty({ description: '피킹 수량' })
  pickedQty: number;

  @ApiProperty({ description: '출고 수량' })
  shippedQty: number;

  @ApiProperty({ description: '취소 정산 수량' })
  canceledQty: number;

  @ApiProperty({ description: 'FOI 상태 (pending/shipped/approved/rejected/partial 등)' })
  status: string;

  @ApiProperty({ description: '원본 Sales Order ID', nullable: true })
  salesOrderId: string | null;

  @ApiProperty({ description: '원본 Sales Order Line ID', nullable: true })
  salesOrderLineId: string | null;

  @ApiProperty({ description: '원본 variant ID', nullable: true })
  variantId: string | null;
}

export class ReservationSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true, required: false })
  fulfillmentOrderItemId?: string | null;

  @ApiProperty({ nullable: true, required: false })
  shipmentLineId?: string | null;

  @ApiProperty()
  skuId: string;

  @ApiProperty()
  warehouseId: string;

  @ApiProperty()
  quantity: number;

  @ApiProperty()
  status: string;

  @ApiProperty({
    nullable: true,
    required: false,
    description:
      '이 출고주문을 core 가 발견한 시각(판매주문 생성 시각, 없으면 출고주문 생성 시각) — 재고를 받는 순서의 칸. 예약 행의 시각이 아니다',
  })
  requestedAt?: Date | null;
}

export class FulfillmentV2ProgressItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  qty: number;

  @ApiProperty()
  shippedQty: number;

  @ApiProperty()
  canceledQty: number;

  @ApiProperty()
  outstandingQty: number;

  @ApiProperty()
  confirmedReservedQty: number;

  @ApiProperty()
  activeLineQty: number;

  @ApiProperty({ description: '입점사 상자 활성 라인 수량(activeLineQty 에 포함, 예약된 것과 같이 센다)' })
  supplierLineQty: number;

  @ApiProperty()
  processing: boolean;

  @ApiProperty()
  recoveryRequired: boolean;

  @ApiProperty()
  status: string;
}

export class FulfillmentV2ProgressDto {
  @ApiProperty()
  status: string;

  @ApiProperty()
  totalQty: number;

  @ApiProperty()
  shippedQty: number;

  @ApiProperty()
  canceledQty: number;

  @ApiProperty()
  outstandingQty: number;

  @ApiProperty()
  confirmedReservedQty: number;

  @ApiProperty({ type: [FulfillmentV2ProgressItemDto] })
  items: FulfillmentV2ProgressItemDto[];
}

export class FulfillmentV2ShipmentSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  status: string;

  @ApiProperty()
  manifestVersion: number;

  @ApiProperty()
  reservationVersion: number;

  @ApiProperty({ nullable: true })
  shippingProfileId: string | null;

  @ApiProperty()
  qty: number;

  @ApiProperty()
  reservedQty: number;
}

export class FoConsolidationDto {
  @ApiProperty({
    enum: ['none', 'mergeable', 'merging', 'merged'],
    description: '합포장 상태. 합칠 수 있음, 합치는 중, 합쳐짐 중 하나이고 해당 없으면 none',
  })
  state: 'none' | 'mergeable' | 'merging' | 'merged';

  @ApiProperty({
    type: [String],
    description: '함께 묶이거나 묶일 수 있는 다른 주문의 주문번호. 수령인 정보는 담지 않는다',
  })
  partnerOrderNos: string[];
}

export class FulfillmentOrderResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true })
  salesOrderId: string | null;

  @ApiProperty({ nullable: true })
  warehouseId: string | null;

  @ApiProperty({ nullable: true, description: '고객이 아는 주문번호(판매주문 display_order_no)' })
  displayOrderNo: string | null;

  @ApiProperty({ nullable: true, description: '판매 채널(medusa/naver/coupang/3pl)' })
  salesChannel: string | null;

  @ApiProperty({ nullable: true })
  warehouseName: string | null;

  @ApiProperty({ type: FoConsolidationDto, nullable: true })
  consolidation: FoConsolidationDto | null;

  @ApiProperty({ nullable: true })
  ownerId: string | null;

  @ApiProperty({
    enum: [
      'created',
      'reserving',
      'ready',
      'unfulfillable',
      'labeled',
      'shipped',
      'canceled',
      'pending',
      'allocated',
      'picking',
      'picked',
      'inspecting',
      'inspected',
      'invoiced',
      'completed',
      'forwarded',
    ],
  })
  status: string;

  @ApiProperty({ nullable: true })
  batchId: string | null;

  @ApiProperty({ enum: ['in_house', '3pl'], nullable: true })
  fulfillmentMode: string | null;

  @ApiProperty({ enum: ['normal', 'high', 'urgent'] })
  priority: string;

  @ApiProperty()
  totalItems: number;

  @ApiProperty()
  totalQty: number;

  @ApiProperty()
  totalReservedQty: number;

  @ApiProperty({ nullable: true })
  reservationFailureReason: string | null;

  @ApiProperty({ nullable: true })
  reservationFailureDetails: unknown | null;

  @ApiProperty({ nullable: true })
  allocatedAt: Date | null;

  @ApiProperty({ nullable: true })
  shippedAt: Date | null;

  @ApiProperty({ nullable: true })
  canceledAt: Date | null;

  @ApiProperty({ nullable: true })
  shippingAddress: unknown | null;

  @ApiProperty({ nullable: true })
  labelNo: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    description: 'FOI 라인 (상세 조회 시에만 포함)',
    type: [FulfillmentOrderItemDto],
    nullable: true,
  })
  items?: FulfillmentOrderItemDto[];

  @ApiProperty({
    description: '재고 예약 레코드 (상세 조회 시에만 포함)',
    type: [ReservationSummaryDto],
    required: false,
  })
  reservations?: ReservationSummaryDto[];

  @ApiProperty({ description: '관리자 액션 차단 사유', type: [String], required: false })
  blockedReasons?: string[];

  @ApiProperty({ description: 'V2 demand-settlement progress', type: FulfillmentV2ProgressDto, required: false })
  progress?: FulfillmentV2ProgressDto;

  @ApiProperty({
    description: 'V2 shipment 목록. 단일 current shipment를 가정하지 않는다.',
    type: [FulfillmentV2ShipmentSummaryDto],
    required: false,
  })
  shipments?: FulfillmentV2ShipmentSummaryDto[];
}

export class LineCompositionItemViewDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuCode: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ description: '판매 1개당 SKU 수량' })
  qtyPerUnit: number;
}

export class FulfillmentOrderLineViewDto {
  @ApiProperty()
  salesOrderLineId: string;

  @ApiProperty()
  productName: string;

  @ApiProperty()
  quantity: number;

  @ApiProperty({ enum: ['matching', 'operator'], nullable: true, description: 'NULL = 아직 굳히지 않음' })
  compositionSource: 'matching' | 'operator' | null;

  @ApiProperty({ type: [LineCompositionItemViewDto] })
  composition: LineCompositionItemViewDto[];
}

/** V2 read contract deliberately has no singular `shipment` or `invoice`. */
export class FulfillmentOrderV2ResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true })
  salesOrderId: string | null;

  @ApiProperty({ nullable: true })
  warehouseId: string | null;

  @ApiProperty({ nullable: true, description: '고객이 아는 주문번호(판매주문 display_order_no)' })
  displayOrderNo: string | null;

  @ApiProperty({ nullable: true, description: '판매 채널(medusa/naver/coupang/3pl)' })
  salesChannel: string | null;

  @ApiProperty({ nullable: true })
  warehouseName: string | null;

  @ApiProperty({ type: FoConsolidationDto, nullable: true })
  consolidation: FoConsolidationDto | null;

  @ApiProperty()
  status: string;

  @ApiProperty()
  totalItems: number;

  @ApiProperty()
  totalQty: number;

  @ApiProperty()
  totalReservedQty: number;

  @ApiProperty({ type: FulfillmentV2ProgressDto })
  progress: FulfillmentV2ProgressDto;

  @ApiProperty({ type: [FulfillmentV2ShipmentSummaryDto] })
  shipments: FulfillmentV2ShipmentSummaryDto[];

  @ApiProperty({ type: [FulfillmentOrderItemDto] })
  items: FulfillmentOrderItemDto[];

  @ApiProperty({ type: [FulfillmentOrderLineViewDto], description: 'FO 항목이 가리키는 판매주문 라인과 그 구성' })
  lines: FulfillmentOrderLineViewDto[];

  @ApiProperty({ type: [ReservationSummaryDto] })
  reservations: ReservationSummaryDto[];
}

export class FulfillmentOrderListResponseDto {
  @ApiProperty({ description: '출고주문 목록', type: [FulfillmentOrderResponseDto] })
  data: FulfillmentOrderResponseDto[];

  @ApiProperty({ description: '전체 개수 (필터 적용 후)' })
  total: number;
}
