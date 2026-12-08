import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDate, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { pickingMethodValues, type PickingMethodEnum } from '../../inventory/schema/enum-values';
import { PendingCancellationResponseDto, ScanRejectionResponseDto } from './shipment-planning.dto';

export type OutboundBatchActor = {
  id: string;
  roles: string[];
};

export class CreateOutboundBatchV2Dto {
  @IsUUID()
  warehouseId: string;

  @ApiProperty({ enum: pickingMethodValues })
  @IsIn(pickingMethodValues)
  pickingMethod: PickingMethodEnum;

  /** multi_order 전용 — 카트 바구니 수 = 이 배치에 담을 수 있는 송장 수 상한. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2147483647)
  cartCapacity?: number;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  name?: string;

  @Type(() => Date)
  @IsDate()
  @IsOptional()
  scheduledPickingAt?: Date;
}

export class ExcludeShipmentFromBatchDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  voidWaybill?: boolean;

  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class ClaimBatchWorkItemDto {
  @IsInt()
  @Min(0)
  expectedLeaseVersion: number;
}

export class HandoffBatchWorkItemDto extends ClaimBatchWorkItemDto {
  @ApiProperty({ enum: ['picker', 'packer'] })
  @IsIn(['picker', 'packer'])
  claimType: 'picker' | 'packer';

  @IsUUID()
  targetWorkerId: string;

  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class BatchClaimStateDto {
  @ApiProperty({ enum: ['unclaimed', 'active', 'expired', 'released'] })
  state: 'unclaimed' | 'active' | 'expired' | 'released';

  @ApiProperty({ nullable: true })
  workerId: string | null;

  @ApiProperty({ nullable: true })
  claimedAt: Date | null;

  @ApiProperty({ nullable: true })
  releasedAt: Date | null;

  @ApiProperty({ nullable: true })
  leaseExpiresAt: Date | null;
}

export class OutboundBatchWorkItemResponseDto {
  id: string;
  batchId: string;
  shipmentId: string;
  status: string;
  leaseVersion: number;
  pickerId: string | null;
  pickerClaimedAt: Date | null;
  pickerReleasedAt: Date | null;
  packerId: string | null;
  packerClaimedAt: Date | null;
  packerReleasedAt: Date | null;
  handedOffAt: Date | null;
  completedAt: Date | null;
  leaseExpiresAt: Date | null;
  exclusionReason: string | null;
  recoveryReason: string | null;
  waitingOperationId: string | null;
  @ApiPropertyOptional({ enum: ['draft', 'canceled'], nullable: true, description: '이탈이 끝나면 박스가 갈 곳' })
  exitTo: 'draft' | 'canceled' | null;
  pickerClaim: BatchClaimStateDto;
  packerClaim: BatchClaimStateDto;
  @ApiPropertyOptional({ type: String, nullable: true, description: '고객이 아는 주문번호. 조회 응답에만 싣는다' })
  displayOrderNo?: string | null;
  @ApiPropertyOptional({ description: '첫 상품명 외 N건. 조회 응답에만 싣는다' })
  itemSummary?: string;
  @ApiPropertyOptional({ description: '상자 줄 수량 합. 배치 상세 응답에만 싣는다' })
  totalQty?: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '활성 송장(무효·실패·포기 아님)의 송장번호. 배치 상세 응답에만 싣는다',
  })
  trackingNo?: string | null;
  @ApiPropertyOptional({
    type: PendingCancellationResponseDto,
    nullable: true,
    description: '현장에서 빠지기를 기다리는 취소. 배치 상세 응답에만 싣는다',
  })
  pendingCancellation?: PendingCancellationResponseDto | null;
  @ApiPropertyOptional({
    type: ScanRejectionResponseDto,
    nullable: true,
    description: '물류앱에서 막혀 아직 풀리지 않은 거절. 배치 상세 응답에만 싣는다',
  })
  scanRejection?: ScanRejectionResponseDto | null;
}

export class OutboundBatchCommandResponseDto {
  @IsUUID()
  operationId: string;

  @ApiProperty({ type: OutboundBatchWorkItemResponseDto })
  workItem: OutboundBatchWorkItemResponseDto;
}

export class CreateOutboundBatchV2ResponseDto {
  operationId: string;
  batchId: string;
}

export class EligibleShipmentResponseDto {
  shipmentId: string;
  warehouseId: string;
  shippingProfileId: string;
  manifestVersion: number;
  reservationVersion: number;
  recipientHash: string;
  totalItems: number;
  totalQty: number;
  waybillId: string;
  trackingNo: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: '고객이 아는 주문번호' })
  displayOrderNo: string | null;
  @ApiProperty({ description: '첫 상품명 외 N건' })
  itemSummary: string;
}

export class BatchPickingAllocationDto {
  id: string;
  workItemId: string;
  shipmentLineId: string;
  skuId: string;
  sourceLocationId: string;
  qty: number;
  sourceStockVersion: number;
  createdAt: Date;
}

export class BatchPickingSnapshotDto {
  @ApiProperty({ enum: ['discrete', 'aggregate_then_sort', 'pick_to_tote'] })
  strategy: 'discrete' | 'aggregate_then_sort' | 'pick_to_tote';
  startedAt: Date;
  @ApiProperty({ type: [BatchPickingAllocationDto] })
  allocations: BatchPickingAllocationDto[];
}

export class OutboundBatchV2DetailDto {
  id: string;
  batchNumber: string;
  name: string;
  warehouseId: string;
  @ApiProperty({ enum: pickingMethodValues })
  pickingMethod: PickingMethodEnum;
  @ApiPropertyOptional({ type: Number, nullable: true })
  cartCapacity: number | null;
  status: 'created' | 'picking' | 'completed' | 'canceled';
  totalItems: number;
  totalQty: number;
  @ApiPropertyOptional()
  scheduledPickingAt?: Date;
  @ApiPropertyOptional()
  startedAt?: Date;
  @ApiPropertyOptional()
  completedAt?: Date;
  @ApiProperty({ type: [OutboundBatchWorkItemResponseDto] })
  workItems: OutboundBatchWorkItemResponseDto[];

  @ApiProperty({ type: Object })
  warehouse: {
    id: string;
    name: string;
    supportedPickingStrategies: Array<'discrete' | 'aggregate_then_sort' | 'pick_to_tote'>;
  };

  @ApiProperty({ type: BatchPickingSnapshotDto, nullable: true })
  picking: BatchPickingSnapshotDto | null;

  @ApiProperty({ type: Object, nullable: true })
  inventorySession: {
    id: string;
    status: string;
    version: number;
    handedInQty: number;
    handedBackQty: number;
    settledQty: number;
    returnedQty: number;
    shortageQty: number;
    recoveryReason: string | null;
    balances: Array<Record<string, unknown>>;
  } | null;

  @ApiProperty({ type: [Object] })
  toteAssignments: Array<{
    id: string;
    shipmentId: string;
    toteId: string;
    toteBarcode: string;
    toteStatus: string;
    assignedBy: string;
    assignedAt: Date;
    releasedAt: Date | null;
  }>;
}

export class OutboundBatchStatusCountsDto {
  @ApiPropertyOptional()
  queued?: number;
  @ApiPropertyOptional()
  picking?: number;
  @ApiPropertyOptional()
  ready_to_pack?: number;
  @ApiPropertyOptional()
  packing?: number;
  @ApiPropertyOptional()
  completed?: number;
  @ApiPropertyOptional()
  short_pick_recovery?: number;
  @ApiPropertyOptional()
  excluded?: number;
  @ApiPropertyOptional()
  withdrawing?: number;
}

export class OutboundBatchV2ListItemDto {
  id: string;
  batchNumber: string;
  name: string;
  warehouseId: string;
  status: string;
  @ApiProperty({ enum: pickingMethodValues })
  pickingMethod: PickingMethodEnum;
  @ApiPropertyOptional({ type: Number, nullable: true })
  cartCapacity: number | null;
  @ApiProperty({ description: '빠진 상자를 뺀 상자별 줄 수의 합' })
  totalItems: number;
  @ApiProperty({ description: '빠진 상자를 뺀 상자 수' })
  totalBoxes: number;
  totalQty: number;
  @ApiProperty({ description: '빼는 중인 박스 수 — 배치 카드의 «빠지는 중 N»' })
  withdrawingItems: number;
  @ApiProperty({
    type: () => OutboundBatchStatusCountsDto,
    description: '작업 항목 상태별 상자 수. 0 인 상태는 키가 없다',
  })
  statusCounts: OutboundBatchStatusCountsDto;
  scheduledPickingAt: Date | null;
  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: '「작업 시작」 시각. null 이면 시작 전 — 송장 인쇄를 켜지 않는다',
  })
  startedAt: Date | null;
  createdAt: Date;
}

export class JoinCandidateLineDto {
  @ApiProperty()
  skuCode: string;
  @ApiProperty()
  skuName: string;
  @ApiProperty()
  qty: number;
}

export class JoinCandidateWaybillDto {
  @ApiProperty()
  id: string;
  @ApiProperty({ type: String, nullable: true })
  trackingNo: string | null;
  @ApiProperty()
  status: string;
  @ApiProperty()
  source: string;
  @ApiProperty()
  carrier: string;
  @ApiProperty({
    description: '앱이 그릴 수 있는 송장인가(한진 발급). 아니면 합류 뒤 출력 없이 진행한다(labelState external).',
  })
  printable: boolean;
}

export class JoinCandidateResponseDto {
  @ApiProperty()
  shipmentId: string;
  @ApiProperty()
  shipmentStatus: string;
  @ApiProperty()
  manifestVersion: number;
  @ApiProperty({ type: [String] })
  orderNos: string[];
  @ApiProperty()
  recipientMasked: string;
  @ApiProperty()
  totalQty: number;
  @ApiProperty({ type: [JoinCandidateLineDto] })
  lines: JoinCandidateLineDto[];
  @ApiProperty({ type: JoinCandidateWaybillDto, nullable: true })
  waybill: JoinCandidateWaybillDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      '송장 밖의 합류 불가 사유 코드(SHIPMENT_ACTIVE_WORK_ITEM 등). null 이면 송장만 보면 된다. ALREADY_IN_THIS_BATCH 는 막는 사유가 아니라 «이미 이 배치에 들어 있다»(합류 응답을 잃은 재시도) — 앱은 합류 없이 송장 출력으로 간다.',
  })
  issue: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: '활성 송장이 있는데 발송할 수 없는 사유 코드(WAYBILL_STALE 등). 송장이 없으면 null — 앱이 발급한다.',
  })
  waybillIssue: string | null;
}
