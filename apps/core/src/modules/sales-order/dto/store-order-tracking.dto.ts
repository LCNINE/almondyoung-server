import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class StoreTrackingEventDto {
  @ApiProperty({ description: '배송 이벤트 상태', example: 'in_transit' })
  status: string;

  @ApiPropertyOptional({ description: '현재 위치', example: '서울 허브터미널' })
  location: string | null;

  @ApiProperty({ description: '이벤트 발생 시각' })
  timestamp: Date;
}

export class StoreShipmentLineDto {
  @ApiProperty({ description: '출고 라인 ID' })
  shipmentLineId: string;

  @ApiProperty({ description: '출고주문 아이템 ID' })
  fulfillmentOrderItemId: string;

  @ApiProperty({ description: 'Core 판매주문 라인 ID' })
  salesOrderLineId: string;

  @ApiPropertyOptional({ description: '채널 주문 상품 ID' })
  channelOrderItemId: string | null;

  @ApiProperty({ description: 'SKU ID' })
  skuId: string;

  @ApiProperty({ description: '이 shipment에 포함된 수량', example: 1 })
  quantity: number;
}

export class StoreDispatchAttemptDto {
  @ApiProperty({ description: '출고 시도 ID' })
  dispatchAttemptId: string;

  @ApiProperty({ description: '출고 시도 순번', example: 1 })
  attemptNo: number;

  @ApiProperty({ description: '운송 증거로 계산한 시도 상태', example: 'in_transit' })
  status: string;

  @ApiProperty({ description: '회수된 출고 시도인지 여부' })
  recalled: boolean;

  @ApiPropertyOptional({ description: '운송장 ID' })
  waybillId: string | null;

  @ApiProperty({ description: '택배사 코드', example: 'CJ' })
  carrier: string;

  @ApiProperty({ description: '택배사 이름', example: 'CJ대한통운' })
  carrierName: string;

  @ApiProperty({ description: '송장번호', example: '1234567890' })
  trackingNumber: string;

  @ApiPropertyOptional({ description: '택배사 배송조회 URL' })
  trackingUrl: string | null;

  @ApiPropertyOptional({ description: '출고일시' })
  dispatchedAt: Date | null;

  @ApiPropertyOptional({ description: '택배사 인수 확인 시각' })
  carrierAcceptedAt: Date | null;

  @ApiPropertyOptional({ description: '출고 회수 시각' })
  recalledAt: Date | null;

  @ApiProperty({ description: '이 출고 시도에 속한 배송 이벤트 목록', type: [StoreTrackingEventDto] })
  trackingEvents: StoreTrackingEventDto[];
}

export const STORE_ORDER_TRACKING_STATUSES = ['not_shipped', 'preparing', 'shipping', 'unknown', 'delivered'] as const;
export type StoreOrderTrackingStatus = (typeof STORE_ORDER_TRACKING_STATUSES)[number];

export const STORE_SHIPMENT_SOURCES = ['wms', 'legacy', 'print', 'sellmate_upload'] as const;
export type StoreShipmentSource = (typeof STORE_SHIPMENT_SOURCES)[number];

export class StoreParcelItemDto {
  @ApiProperty({ example: '속눈썹 영양제' })
  productName: string;

  @ApiProperty({ example: 1 })
  quantity: number;
}

export class StoreShipmentDto {
  @ApiProperty({ description: '이 배송 묶음의 유일 키 — 목록 key 는 이것으로 쓴다' })
  legId: string;

  @ApiProperty({
    description:
      '송장 출처 — wms 상자·legacy 상자·print 외주·sellmate_upload 셀메이트 발송파일. sellmate_upload 는 택배사 사건 전까지 status unknown',
    enum: STORE_SHIPMENT_SOURCES,
  })
  source: StoreShipmentSource;

  @ApiPropertyOptional({ description: 'Shipment ID (선발급 legacy 송장은 null)' })
  shipmentId: string | null;

  @ApiProperty({
    description: '출고주문 ID. source 가 sellmate_upload·print 이면 출고주문이 아니다 — 목록 key 는 legId 로 옮길 것',
    deprecated: true,
  })
  fulfillmentOrderId: string;

  @ApiProperty({ description: '이 주문에서 shipment에 연결된 출고주문 ID 목록', type: [String] })
  fulfillmentOrderIds: string[];

  @ApiProperty({ description: '택배사 코드', example: 'CJ' })
  carrier: string;

  @ApiProperty({ description: '택배사 이름', example: 'CJ대한통운' })
  carrierName: string;

  @ApiProperty({ description: '송장번호', example: '1234567890' })
  trackingNumber: string;

  @ApiPropertyOptional({ description: '택배사 배송조회 URL' })
  trackingUrl: string | null;

  @ApiProperty({
    description: '출고 상태. unknown = 송장은 있으나 택배사 사건이 아직 없어 배송 상태를 모른다',
    example: 'in_transit',
  })
  status: string;

  @ApiPropertyOptional({ description: '출고일시' })
  shippedAt: Date | null;

  @ApiPropertyOptional({ description: '배송완료일시' })
  deliveredAt: Date | null;

  @ApiPropertyOptional({ description: '예상 도착일' })
  eta: Date | null;

  @ApiProperty({ description: '배송 이벤트 목록', type: [StoreTrackingEventDto] })
  trackingEvents: StoreTrackingEventDto[];

  @ApiProperty({ description: '현재 주문에 속한 shipment line 목록', type: [StoreShipmentLineDto] })
  lines: StoreShipmentLineDto[];

  @ApiProperty({ description: '재출고와 회수를 포함한 출고 시도 이력', type: [StoreDispatchAttemptDto] })
  dispatchAttempts: StoreDispatchAttemptDto[];

  @ApiPropertyOptional({ type: [StoreParcelItemDto], description: '업로드 송장에 담긴 상품. 모르면 생략' })
  parcelItems?: StoreParcelItemDto[];
}

export class StoreOrderTrackingResponseDto {
  @ApiProperty({ description: 'Core 판매주문 ID' })
  orderId: string;

  @ApiProperty({ description: '채널 주문 ID (Medusa order ID)' })
  channelOrderId: string;

  @ApiProperty({
    description:
      '전체 배송 상태. unknown = 송장은 등록됐지만 배송 상태를 확인 중(택배사 사건 없는 셀메이트 업로드 송장). 그런 송장이 남아 있으면 delivered 가 아니다',
    enum: STORE_ORDER_TRACKING_STATUSES,
    example: 'shipping',
  })
  status: StoreOrderTrackingStatus;

  @ApiProperty({ description: '출고 정보 목록', type: [StoreShipmentDto] })
  shipments: StoreShipmentDto[];

  @ApiPropertyOptional({ description: '아직 보내지 않은 상품이 남아 있다(업로드 송장에 담긴 상품으로 판단)' })
  hasUnshippedItems?: boolean;
}

export class StoreReturnProgressResponseDto {
  @ApiPropertyOptional({ description: '회수 택배사 (carrier enum)', example: 'HANJIN' })
  carrier: string | null;

  @ApiPropertyOptional({ description: '회수 택배사 표시 이름', example: '한진택배' })
  carrierName: string | null;

  @ApiPropertyOptional({ description: '회수 송장번호' })
  waybillNo: string | null;

  @ApiProperty({
    description:
      '회수 상태 — none: 회수 접수 전·없음, requested: 회수 접수됨, picked_up: 기사님이 가져감, cancelled: 회수 취소',
    enum: ['none', 'requested', 'picked_up', 'cancelled'],
  })
  pickupStatus: 'none' | 'requested' | 'picked_up' | 'cancelled';

  @ApiPropertyOptional({ description: '회수해 간 시각' })
  pickedUpAt: Date | null;

  @ApiPropertyOptional({ description: '창고 도착 시각' })
  arrivedAt: Date | null;

  @ApiPropertyOptional({ description: '검수 시각' })
  inspectedAt: Date | null;

  @ApiPropertyOptional({ description: '정산(환불) 시각' })
  settledAt: Date | null;
}
