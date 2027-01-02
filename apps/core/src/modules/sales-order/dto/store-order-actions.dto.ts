import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

// 교환(`exchange`)은 K8 PR 10 에서 닫았다가 PR11b 가 다시 연다 — 인쇄 줄이 아닌 청구 가능한 소포가 있을 때만(N4).
export type StoreOrderAction = 'cancel' | 'track' | 'return' | 'exchange' | 'receipt';

export type StoreFulfillmentStatus =
  | 'not_created' // FO 없음 = 결제완료·출고대기
  | 'preparing' // 상품 준비 중 (예약/피킹/패킹/복구 흡수)
  | 'shipping' // 배송 중 (하나 이상 상자 이동)
  | 'partially_shipping' // 일부 상품 배송 중 — 업로드 송장에 담긴 상품이 주문보다 적다. 고객 응답에만 낸다
  | 'delivered' // 배송 완료 (모든 활성 상자 배송완료)
  | 'canceled' // 이행 취소 (모든 FO canceled)
  // 송장은 등록됐지만 배송 상태 확인 중 — 셀메이트 업로드 송장만 있고 택배사 사건이 없어 배송조회 전체가 unknown 인 주문.
  // 고객 응답에만 내는 투영이다(진행 단계 사다리 store_phase 는 이 값을 내지 않는다)
  | 'unknown';

export type StoreRefundStatus =
  | 'none'
  | 'pending'
  | 'manual_pending'
  | 'succeeded'
  | 'failed'
  // 채널 주문 정산(#1016 36번 재설계 §8.2) — 스토어프론트 PR 4 가 먼저 안다
  | 'delayed'
  | 'transfer_pending';

export type StoreCancelUnavailableReason =
  | 'already_shipped'
  | 'already_cancelled'
  | 'channel_order'
  | 'already_processing'
  | 'print_in_production'
  // 다운로드(exercise)된 디지털 상품이 포함된 주문 — 회수가 불가하므로 셀프 취소 차단
  | 'digital_downloaded';

export type StoreClaimStatus = 'none' | 'return_requested' | 'returning' | 'completed';

/** 분할/합배송 진행 요약 (활성 상자 수 기준). */
export class ShipmentProgressDto {
  @ApiProperty({ description: '활성 상자 수 (canceled/superseded 제외)' })
  total: number;

  @ApiProperty({ description: '이동한 상자 수 (배송중+배송완료)' })
  shipped: number;

  @ApiProperty({ description: '배송완료 상자 수' })
  delivered: number;
}

/**
 * 고객에게 노출할 환불 요약 정보.
 *
 * Core가 Wallet 상태와 businessLinks를 조합해 생성한다.
 * 내부 에러 코드, provider raw error, PG transaction key 등 운영 민감 정보는 포함하지 않는다.
 */
export class RefundSummaryDto {
  @ApiProperty({ enum: ['none', 'pending', 'manual_pending', 'succeeded', 'failed', 'delayed', 'transfer_pending'] })
  status: StoreRefundStatus;

  @ApiPropertyOptional({ description: '환불 금액 (KRW 기준 원 단위)' })
  amount: number | null;

  @ApiProperty()
  currency: string;

  @ApiPropertyOptional({ description: '결제 수단 표시 레이블 (예: 신용카드, 카카오페이)' })
  paymentMethodLabel: string | null;

  @ApiProperty({ description: '수동 처리가 필요한 경우 true' })
  manualRequired: boolean;

  @ApiPropertyOptional({ description: '고객 안내 메시지 (상태별 템플릿 문구)' })
  expectedProcessingMessage: string | null;

  @ApiPropertyOptional()
  lastUpdatedAt: string | null;
}

export class StoreShippedItemDto {
  @ApiProperty({ description: '채널 주문 상품 ID(Medusa line item id)' })
  channelOrderItemId: string;

  @ApiProperty({ description: '취소를 뺀 주문 수량' })
  orderedQuantity: number;

  @ApiProperty({ description: '보낸 수량' })
  shippedQuantity: number;
}

export class StoreOrderActionsResponseDto {
  @ApiProperty()
  orderId: string;

  @ApiProperty()
  channelOrderId: string;

  @ApiProperty({ enum: ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'timeout'] })
  orderStatus: string;

  @ApiProperty({
    enum: ['not_created', 'preparing', 'shipping', 'partially_shipping', 'delivered', 'canceled', 'unknown'],
    description: 'unknown = 송장은 등록됐지만 배송 상태 확인 중(배송조회 전체 상태와 같은 판정)',
  })
  fulfillmentStatus: StoreFulfillmentStatus;

  @ApiPropertyOptional({ type: [StoreShippedItemDto], description: '일부 상품 배송 중일 때만 — 상품별 보낸 수량' })
  shippedItems?: StoreShippedItemDto[];

  @ApiPropertyOptional({ description: '준비 단계에서 남은 상품이 모두 인쇄물이고 제작 중인지 여부' })
  printInProduction?: boolean;

  @ApiPropertyOptional({ type: ShipmentProgressDto, description: '분할/합배송 진행 요약 (활성 상자 0개면 생략)' })
  shipmentProgress?: ShipmentProgressDto;

  @ApiProperty({ enum: ['none', 'pending', 'manual_pending', 'succeeded', 'failed', 'delayed', 'transfer_pending'] })
  refundStatus: StoreRefundStatus;

  @ApiPropertyOptional({ type: RefundSummaryDto, description: '환불 상세 요약 (취소/부분취소 주문에서 제공)' })
  refundSummary?: RefundSummaryDto;

  @ApiProperty({ enum: ['cancel', 'track', 'return', 'exchange', 'receipt'], isArray: true })
  availableActions: StoreOrderAction[];

  @ApiProperty({ enum: ['none', 'return_requested', 'returning', 'completed'] })
  claimStatus: StoreClaimStatus;

  @ApiPropertyOptional({
    enum: [
      'already_shipped',
      'already_cancelled',
      'channel_order',
      'already_processing',
      'print_in_production',
      'digital_downloaded',
    ],
  })
  cancelUnavailableReason?: StoreCancelUnavailableReason;

  /**
   * 결제 상태. 현재는 결제확인된 주문만 WMS로 수집되므로 항상 'paid'.
   * 무통장입금 도입 시 Wallet intent 상태를 조회해 'awaiting_payment'로 분기한다.
   */
  @ApiPropertyOptional({ enum: ['paid', 'awaiting_payment'] })
  paymentStatus?: 'paid' | 'awaiting_payment';

  @ApiPropertyOptional()
  channelInfo?: {
    channel: string;
    cancelUrl?: string;
    returnUrl?: string;
  };
}

export class StoreBatchOrderActionsRequestDto {
  @ApiProperty({
    description: 'Medusa 주문 ID 목록 (한 페이지 분량)',
    type: String,
    isArray: true,
    example: ['order_01ABC', 'order_01DEF'],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  channelOrderIds: string[];
}

export class StoreCancelOrderDto {
  @ApiPropertyOptional({
    description: '취소 사유 코드',
    enum: ['CHANGE_OF_MIND', 'WRONG_ORDER', 'FOUND_CHEAPER', 'DELAY', 'OTHER'],
    example: 'CHANGE_OF_MIND',
  })
  @IsString()
  @IsIn(['CHANGE_OF_MIND', 'WRONG_ORDER', 'FOUND_CHEAPER', 'DELAY', 'OTHER'])
  @IsOptional()
  reasonCode?: string;

  @ApiPropertyOptional({ description: '취소 사유 상세', maxLength: 500 })
  @IsString()
  @MaxLength(500)
  @IsOptional()
  reasonDetail?: string;

  @ApiPropertyOptional({
    description:
      '인쇄 상품을 빼고 나머지만 취소한다. 첫 요청이 409 PRINT_PARTIAL_CANCEL_AVAILABLE 이면 고객 동의 뒤 true 로 다시 보낸다',
  })
  @IsBoolean()
  @IsOptional()
  excludePrint?: boolean;
}
