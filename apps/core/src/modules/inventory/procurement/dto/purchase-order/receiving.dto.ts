import { WarehouseOperationVersionDto } from '../../../core/services/warehouse-operation-contract';
import { UUID_PATTERN } from '../../../stock-projection/dto/stock-summary-by-group.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { IsCalendarDateConstraint } from '../../../shared/dto/calendar-date.validator';
import {
  INSPECTION_REASONS,
  type DiscrepancyKind,
  type InspectionReason,
} from '../../services/purchase-order-inspection.rules';

@ValidatorConstraint({ name: 'uniqueSkuIds' })
class UniqueSkuIdsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    const skuIds: string[] = [];
    for (const line of value) {
      if (typeof line !== 'object' || line === null || !('skuId' in line) || typeof line.skuId !== 'string') {
        return false;
      }
      skuIds.push(line.skuId);
    }
    return new Set(skuIds).size === skuIds.length;
  }

  defaultMessage(): string {
    return '같은 품목이 두 번 들어 있습니다';
  }
}

export class ReceivePurchaseOrderLineDto {
  @ApiProperty()
  @IsUUID()
  skuId: string;

  @ApiProperty({ description: '1 이상의 정수' })
  @IsInt({ message: '수량은 1 이상의 정수여야 합니다' })
  @Min(1, { message: '수량은 1 이상이어야 합니다' })
  quantity: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  memo?: string;
}

export class ReceivePurchaseOrderDto extends WarehouseOperationVersionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  idempotencyKey: string;

  @ApiProperty({ description: '요청한 현장의 창고. 발주 출발 창고와 같아야 한다' })
  @IsUUID()
  warehouseId: string;

  @ApiPropertyOptional({ description: '비우면 입고기본존' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiProperty({ type: [ReceivePurchaseOrderLineDto] })
  @IsArray()
  @ArrayMinSize(1, { message: '받을 품목이 없습니다' })
  @ValidateNested({ each: true })
  @Type(() => ReceivePurchaseOrderLineDto)
  @Validate(UniqueSkuIdsConstraint)
  lines: ReceivePurchaseOrderLineDto[];
}

export class InspectPurchaseOrderLineDto {
  @ApiProperty()
  @IsUUID()
  skuId: string;

  @ApiProperty({ description: '센 수량. 0 이상의 정수' })
  @IsInt({ message: '수량은 0 이상의 정수여야 합니다' })
  @Min(0, { message: '수량은 0 이상이어야 합니다' })
  countedQty: number;

  @ApiPropertyOptional({ enum: [...INSPECTION_REASONS], description: '예정과 다를 때만 쓴다' })
  @IsOptional()
  @IsIn([...INSPECTION_REASONS])
  reason?: InspectionReason;
}

export class InspectPurchaseOrderDto extends WarehouseOperationVersionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  idempotencyKey: string;

  @ApiProperty({ description: '요청한 현장의 창고. 발주 출발 창고와 같아야 한다' })
  @IsUUID()
  warehouseId: string;

  @ApiProperty({ type: [InspectPurchaseOrderLineDto] })
  @IsArray()
  @ArrayMinSize(1, { message: '검수한 품목이 없습니다' })
  @ValidateNested({ each: true })
  @Type(() => InspectPurchaseOrderLineDto)
  @Validate(UniqueSkuIdsConstraint)
  lines: InspectPurchaseOrderLineDto[];
}

export class SupplierNotificationDto {
  @ApiProperty({ description: 'true 면 발주처에 전달함으로 표시, false 면 되돌린다' })
  @IsBoolean()
  notified: boolean;
}

export class CancelPurchaseOrderReceiptLineDto extends WarehouseOperationVersionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(90)
  idempotencyKey: string;

  @ApiPropertyOptional({ description: '취소할 수량. 비우면 적치·회송·취소가 없는 줄 전체를 취소한다', minimum: 1 })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  quantity?: number;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '화면에서 본 기록의 마지막 수정 내역. 보내면 그 뒤에 누가 고쳤을 때 409',
  })
  @IsOptional()
  @IsUUID()
  lastEditId?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: '화면에서 본 창고. 보내면 그 뒤에 다른 창고로 옮겨졌을 때 409',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Matches(UUID_PATTERN)
  expectedWarehouseId?: string;
}

export class ShortClosePurchaseOrderLineDto {
  @ApiProperty({ description: '잔량 포기 사유' })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty({ message: '사유를 입력하세요' })
  @MaxLength(500)
  reason: string;
}

export class UpdateLineExpectedArrivalDto {
  @ApiProperty({ nullable: true, description: 'YYYY-MM-DD 또는 null(비움)' })
  @IsDefined()
  @ValidateIf((_, value) => value !== null)
  @Validate(IsCalendarDateConstraint)
  expectedArrival: string | null;
}

export class PurchaseOrderReceiptLineResultDto {
  @ApiProperty()
  receiptLineId: string;

  @ApiProperty()
  skuId: string;

  @ApiProperty()
  quantity: number;
}

export class PurchaseOrderReceiptResponseDto {
  @ApiProperty()
  receiptId: string;

  @ApiProperty()
  poId: string;

  @ApiProperty({ type: [PurchaseOrderReceiptLineResultDto] })
  lines: PurchaseOrderReceiptLineResultDto[];
}

export class PurchaseOrderReceiptCancelResponseDto {
  @ApiProperty()
  poId: string;

  @ApiProperty()
  skuId: string;

  @ApiProperty()
  quantity: number;

  @ApiProperty()
  receiptLineId: string;
}

export class PurchaseOrderInspectionDiscrepancyResultDto {
  @ApiProperty({ enum: ['short', 'over'] })
  kind: DiscrepancyKind;

  @ApiProperty({ enum: [...INSPECTION_REASONS] })
  reason: InspectionReason;

  @ApiProperty()
  quantity: number;
}

export class PurchaseOrderInspectionLineResultDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  receivedQty: number;

  @ApiProperty({ description: '발주 외로 받은 초과 수량' })
  extraQty: number;

  @ApiPropertyOptional({ type: PurchaseOrderInspectionDiscrepancyResultDto, nullable: true })
  discrepancy: PurchaseOrderInspectionDiscrepancyResultDto | null;
}

export class PurchaseOrderInspectionResultDto {
  @ApiProperty()
  inspectionId: string;

  @ApiProperty()
  poId: string;

  @ApiPropertyOptional({ nullable: true })
  receiptId: string | null;

  @ApiPropertyOptional({ nullable: true })
  extraReceiptId: string | null;

  @ApiProperty({ type: [PurchaseOrderInspectionLineResultDto] })
  lines: PurchaseOrderInspectionLineResultDto[];
}
