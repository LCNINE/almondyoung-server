import type { SystemPrincipal } from '@app/authorization';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { NeedsInfoIssueDto } from './outbound-preparation.dto';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { StockGivenDto } from './stock-given.dto';
import { StockHoldViewDto } from './stock-hold-view.dto';
import { AddressDto } from './address.dto';
import type { CombinedAllocationTier } from '../allocation-tier/combined-tier';

export class ShipmentCommandReasonDto {
  @IsString()
  @IsNotEmpty()
  reason: string;

  @IsString()
  @IsOptional()
  reasonCode?: string;

  @IsString()
  @IsOptional()
  requestChannel?: string;

  @IsUUID()
  @IsOptional()
  csCaseId?: string;

  @IsString()
  @IsOptional()
  note?: string;
}

export class ShipmentSplitMoveDto {
  @IsUUID()
  shipmentLineId: string;

  @IsInt()
  @Min(1)
  expectedLineVersion: number;

  @IsInt()
  @Min(1)
  qty: number;
}

export class SplitShipmentDto extends ShipmentCommandReasonDto {
  @IsInt()
  @Min(1)
  expectedManifestVersion: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ShipmentSplitMoveDto)
  moves: ShipmentSplitMoveDto[];

  /** 켜면 새 상자가 재고를 먼저 받는다. 기본은 원래 상자가 먼저 — 분할은 순서만 정하고 예약 수량은 배정 함수가 정한다 */
  @ApiProperty({ description: '켜면 새 상자가 재고를 먼저 받는다. 기본은 원래 상자가 먼저', required: false })
  @IsOptional()
  @IsBoolean()
  newBoxFillsFirst?: boolean;
}

/** 미예약 몫 전부를 새 상자로 나눈다 — 몫은 서버가 잠금 뒤에 정하므로 라인을 받지 않는다. */
export class SplitUnreservedShipmentDto extends ShipmentCommandReasonDto {
  @IsInt()
  @Min(1)
  expectedManifestVersion: number;
}

export class ReviseShipmentRecipientDto extends ShipmentCommandReasonDto {
  @IsInt()
  @Min(1)
  expectedManifestVersion: number;

  @ApiProperty({ description: '수령 정보 스냅샷. 비번만 정정할 때는 생략한다', required: false })
  @ValidateNested()
  @Type(() => AddressDto)
  @IsOptional()
  recipientSnapshot?: AddressDto;

  // 공동현관 비번은 recipient_snapshot 밖의 크리덴셜이다. 이것만 정정하면 스냅샷도
  // manifestVersion 도 움직이지 않는다 — 둘은 합배송 그룹핑·송장 멱등성의 입력이라
  // 배송 지시가 그대로인데 올라가면 멀쩡한 송장이 stale 로 무효화된다.
  @ApiProperty({ description: '공동현관 출입 비밀번호 (송장 발행 전용). 공백이면 정정하지 않는다', required: false })
  @IsString()
  @IsOptional()
  entrancePassword?: string;
}

export class PlanShipmentDto {
  @IsUUID()
  shippingProfileId: string;

  @IsInt()
  @Min(1)
  expectedManifestVersion: number;

  @IsInt()
  @Min(1)
  expectedReservationVersion: number;
}

export class CancelShipmentLineDto {
  @IsUUID()
  shipmentLineId: string;

  @IsInt()
  @Min(1)
  expectedLineVersion: number;

  @IsInt()
  @Min(1)
  qty: number;
}

export class CancelShipmentOutstandingDto extends ShipmentCommandReasonDto {
  @IsInt()
  @Min(1)
  expectedManifestVersion: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CancelShipmentLineDto)
  lines: CancelShipmentLineDto[];
}

export type ShipmentPlanningActor = {
  id: string;
  roles: string[];
  /** 시스템 행위자만 갖는다(`FULFILLMENT_SYSTEM_ACTOR`). */
  principal?: SystemPrincipal;
};

export class ShipmentLineOriginResponseDto {
  @ApiProperty()
  salesOrderLineId: string;

  @ApiProperty()
  salesOrderId: string;

  @ApiProperty()
  salesChannel: string;

  @ApiProperty()
  channelOrderId: string;

  @ApiProperty({ nullable: true, description: '고객이 아는 주문번호(판매주문 display_order_no)' })
  displayOrderNo: string | null;

  @ApiProperty({ nullable: true })
  channelOrderItemId: string | null;

  @ApiProperty({ nullable: true })
  channelProductId: string | null;
}

export class ShipmentLineReservationResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true })
  shipmentLineId: string | null;

  @ApiProperty()
  quantity: number;

  @ApiProperty()
  status: string;
}

export class ShipmentLineDeliveryProfileResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;
}

export class ShipmentLineDetailResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  fulfillmentOrderId: string;

  @ApiProperty()
  fulfillmentOrderItemId: string;

  @ApiProperty()
  skuId: string;

  @ApiProperty({ nullable: true, description: '상품명(옵션 포함)' })
  skuName: string | null;

  @ApiProperty({ nullable: true })
  skuCode: string | null;

  @ApiProperty({
    type: ShipmentLineDeliveryProfileResponseDto,
    nullable: true,
    description: 'SKU 에 지금 지정된 배송 프로필. 상자 확정은 담긴 SKU 가 모두 같은 프로필이어야 받는다',
  })
  deliveryProfile: ShipmentLineDeliveryProfileResponseDto | null;

  @ApiProperty()
  qty: number;

  @ApiProperty()
  reservedQty: number;

  @ApiProperty()
  inspectedQty: number;

  @ApiProperty()
  lineVersion: number;

  @ApiProperty({ type: ShipmentLineOriginResponseDto, nullable: true })
  origin: ShipmentLineOriginResponseDto | null;

  @ApiProperty({ type: [ShipmentLineReservationResponseDto] })
  reservations: ShipmentLineReservationResponseDto[];
}

// 구 ShipmentInvoiceHistoryResponseDto → waybill 소비처 전환(Task 8). 필드는 wmsTables.waybills 컬럼과 맞춤
// (trackingNo 는 waybill 이 pending/allocated 상태일 때 null 가능 — invoices 와 달리 not-null 아님).
export class ShipmentWaybillHistoryResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  status: string;

  @ApiProperty({ nullable: true })
  trackingNo: string | null;

  @ApiProperty()
  carrier: string;

  @ApiProperty()
  manifestVersion: number;

  @ApiProperty({ nullable: true })
  issuedAt: Date | null;

  @ApiProperty({ nullable: true })
  voidedAt: Date | null;

  // 멈춘 발급(pending/allocated)을 운영자가 풀지 판단하는 근거다 — 상자 상세의 «발급 중단» 경고가 읽는다(#1241).
  @ApiProperty({ nullable: true })
  lastError: string | null;

  @ApiProperty({ nullable: true, description: '일시적 거절로 멈춘 경우 다음 재시도 시각' })
  nextAttemptAt: Date | null;
}

export class ShipmentWorkItemHistoryResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  status: string;
}

export class ShipmentDispatchAttemptHistoryResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  attemptNo: number;

  @ApiProperty()
  status: string;

  // Task 12(contract): dispatch_attempts.invoice_id 드롭 — waybill_id 로 대체. admin-web 소비 필드명 변경 필요(follow-up).
  @ApiProperty({ nullable: true })
  waybillId: string | null;

  @ApiProperty({ nullable: true })
  dispatchedAt: Date | null;

  @ApiProperty({ nullable: true })
  recalledAt: Date | null;

  @ApiProperty({ nullable: true })
  recoveryCode: string | null;

  @ApiProperty({ type: [Object] })
  sources: Array<{
    id: string;
    shipmentLineId: string;
    sourceLocationId: string;
    quantity: number;
    stockEventId: string | null;
  }>;

  @ApiProperty({ type: [Object] })
  trackingEvents: Array<{
    id: string;
    status: string;
    location: string | null;
    timestamp: Date;
    providerEventId: string | null;
  }>;
}

export class ShipmentOperationHistoryResponseDto {
  @ApiProperty()
  operationId: string;

  @ApiProperty()
  type: string;

  @ApiProperty()
  status: string;

  @ApiProperty({ nullable: true })
  lastError: string | null;

  @ApiProperty()
  operatorId: string;

  @ApiProperty()
  reason: string;

  @ApiProperty({ nullable: true })
  reasonCode: string | null;

  @ApiProperty({ nullable: true })
  requestChannel: string | null;

  @ApiProperty({ nullable: true })
  note: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ nullable: true })
  completedAt: Date | null;

  @ApiProperty({ enum: ['source', 'target'], description: '이 작업에서 이 상자의 역할' })
  role: 'source' | 'target';
}

export class ShipmentSummaryResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  status: string;

  /** 창고 상자의 창고. 입점사 상자(K3)는 null 이고 supplierId 가 있다 */
  @ApiProperty({ nullable: true, type: String })
  warehouseId: string | null;

  @ApiProperty({ nullable: true, type: String })
  supplierId: string | null;

  @ApiProperty()
  manifestVersion: number;

  @ApiProperty()
  reservationVersion: number;

  @ApiProperty()
  totalQty: number;

  @ApiProperty()
  reservedQty: number;

  @ApiProperty()
  inspectedQty: number;

  @ApiProperty({ nullable: true })
  recoveryCode: string | null;

  @ApiProperty({
    type: StockGivenDto,
    nullable: true,
    description:
      '순위 변경으로 재고를 잃은 마지막 기록 — 시각과 그때 재고를 받은 주문. 우선 상자가 아니고 지금 모자란 draft 상자에만 싣는다',
  })
  stockGiven: StockGivenDto | null;

  @ApiProperty({
    enum: ['priority', 'normal', 'low', 'hold', 'mixed'],
    description: '상자 줄의 출고주문 항목 순위 — 모두 같으면 그 값, 갈리면 mixed',
  })
  allocationTier: CombinedAllocationTier;

  @ApiProperty({ type: [String], description: '상자 줄이 속한 출고주문(합포장이면 여럿, 정렬) — 순위 명령의 대상' })
  fulfillmentOrderIds: string[];

  @ApiProperty({ type: StockHoldViewDto, required: false })
  stockHold?: StockHoldViewDto;
}

export class PendingCancellationItemResponseDto {
  @ApiProperty()
  shipmentLineId: string;

  @ApiProperty({ nullable: true, type: String })
  salesOrderLineId: string | null;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ description: '이 줄에서 취소될 수량' })
  qty: number;
}

/** 상자가 현장에서 빠지기를 기다리는 취소 */
export class PendingCancellationResponseDto {
  @ApiProperty()
  operationId: string;

  @ApiProperty({ type: [PendingCancellationItemResponseDto] })
  lines: PendingCancellationItemResponseDto[];
}

export class ScanRejectionHandoffResponseDto {
  @ApiProperty()
  at: Date;

  @ApiProperty({ nullable: true, type: String, description: '넘겨받은 작업자' })
  workerId: string | null;
}

export class ScanRejectionNewWaybillResponseDto {
  @ApiProperty()
  issuedAt: Date;

  @ApiProperty({ description: '새 송장 번호' })
  trackingNo: string;
}

/** 물류앱 출고 저장이 관리자 손이 필요한 사유로 거절돼 막힌 상자 */
export class ScanRejectionResponseDto {
  @ApiProperty({ description: '거절 코드' })
  code: string;

  @ApiProperty({ nullable: true, type: String, description: '출고 준비가 막힌 경우의 세부 사유' })
  reasonCode: string | null;

  @ApiProperty({ description: '관리자에게 보일 사유 문장' })
  message: string;

  @ApiProperty({ enum: ['release_tote', 'check_waybill', 'handoff_worker', 'review_box'] })
  action: 'release_tote' | 'check_waybill' | 'handoff_worker' | 'review_box';

  @ApiProperty({ enum: ['simple_scan', 'simple_force', 'location_scan', 'location_force'] })
  route: 'simple_scan' | 'simple_force' | 'location_scan' | 'location_force';

  @ApiProperty({ nullable: true, type: String })
  barcode: string | null;

  @ApiProperty({ nullable: true, type: String, description: '찍은 바코드의 상품 이름' })
  skuName: string | null;

  @ApiProperty({ nullable: true, type: Number })
  quantity: number | null;

  @ApiProperty({ description: '거절된 작업자' })
  actorId: string;

  @ApiProperty()
  rejectedAt: Date;

  @ApiProperty({
    type: ScanRejectionHandoffResponseDto,
    nullable: true,
    description: '거절 뒤 담당을 넘겼으면 그 시각과 받은 작업자 — 작업자가 다시 찍기를 기다린다',
  })
  handedOff: ScanRejectionHandoffResponseDto | null;

  @ApiProperty({
    type: ScanRejectionNewWaybillResponseDto,
    nullable: true,
    description: '송장 때문에 막힌 뒤 출고할 수 있는 새 송장이 발급됐으면 — 작업자가 새 송장으로 다시 찍기를 기다린다',
  })
  newWaybill: ScanRejectionNewWaybillResponseDto | null;
}

export class ShipmentDetailResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  status: string;

  /** 창고 상자의 창고. 입점사 상자(K3)는 null 이고 supplierId 가 있다 */
  @ApiProperty({ nullable: true, type: String })
  warehouseId: string | null;

  @ApiProperty({ nullable: true, type: String })
  supplierId: string | null;

  @ApiProperty()
  manifestVersion: number;

  @ApiProperty()
  reservationVersion: number;

  @ApiProperty({ nullable: true })
  recipientSnapshot: unknown;

  @ApiProperty({ type: [ShipmentLineDetailResponseDto] })
  lines: ShipmentLineDetailResponseDto[];

  // Task 8: invoices → waybills. admin-web 소비 필드명 변경 필요 — Task 9 클라이언트 확인과 함께 follow-up.
  @ApiProperty({ type: [ShipmentWaybillHistoryResponseDto] })
  waybills: ShipmentWaybillHistoryResponseDto[];

  @ApiProperty({ type: [ShipmentWorkItemHistoryResponseDto] })
  workItems: ShipmentWorkItemHistoryResponseDto[];

  @ApiProperty({ type: [ShipmentDispatchAttemptHistoryResponseDto] })
  dispatchAttempts: ShipmentDispatchAttemptHistoryResponseDto[];

  @ApiProperty({ type: [ShipmentOperationHistoryResponseDto] })
  operations: ShipmentOperationHistoryResponseDto[];

  @ApiProperty({ type: PendingCancellationResponseDto, nullable: true })
  pendingCancellation: PendingCancellationResponseDto | null;

  @ApiProperty({ type: ScanRejectionResponseDto, nullable: true, description: '물류앱에서 막혀 아직 풀리지 않은 거절' })
  scanRejection: ScanRejectionResponseDto | null;

  @ApiProperty({
    type: [NeedsInfoIssueDto],
    description: '준비 전 상자가 상자 확정에서 거절될 정보 부족 문제. 없으면 빈 배열',
  })
  needsInfo: NeedsInfoIssueDto[];
}

export class FulfillmentOperationResponseDto {
  @ApiProperty()
  operationId: string;

  @ApiProperty()
  type: string;

  @ApiProperty()
  status: string;

  @ApiProperty({ nullable: true })
  resourceType: string | null;

  @ApiProperty({ nullable: true })
  resourceId: string | null;

  @ApiProperty({ nullable: true })
  lastError: string | null;

  @ApiProperty({ nullable: true })
  responseSnapshot: unknown;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ nullable: true })
  completedAt: Date | null;
}

export class FulfillmentRequestOutcomeDto {
  @ApiProperty({ description: '요청 키 기록이 있으면 처리된 것이다(기록과 처리는 한 트랜잭션)' })
  processed: boolean;

  @ApiProperty({ nullable: true })
  operationId: string | null;

  @ApiProperty({ nullable: true })
  status: string | null;

  @ApiProperty({ nullable: true })
  completedAt: Date | null;
}
