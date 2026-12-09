import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { Type, TypeOptions } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsInt,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { AddressDto } from '../../fulfillment/dto/address.dto';
import { ALLOCATION_TIERS } from '../../fulfillment/dto/allocation-tier.dto';
import { LineCompositionItemDto } from '../../fulfillment/line-composition-edit/line-composition-edit.dto';
import { ShipmentCommandReasonDto } from '../../fulfillment/dto/shipment-planning.dto';
import { carrierEnum } from '../../inventory/schema/inventory.schema';
import type { AllocationTier } from '../../fulfillment/stock-allocation/allocate';
import { EXTRA_SEND_REASONS } from '../../sales-order/lines/core-added-line';
import type { ExtraSendReason } from '../../sales-order/lines/core-added-line';
import { CANCEL_EDIT_REASONS } from '../order-edit.types';
import type { CancelEditReason, Carrier } from '../order-edit.types';

export const ORDER_EDIT_KINDS = [
  'allocation_tier',
  'line_composition',
  'split_unreserved',
  'split',
  'direct_delivery',
  'direct_delivery_dispatch',
  'direct_delivery_return',
  'recipient',
  'consolidate',
  'cancel',
  'send_extra',
] as const;

/** 송장 번호에 하이픈·공백이 아닌 글자가 하나는 있다 — 커널이 정규화(`normalizeTrackingNo`)한 값이 빈 문자열이면 적용에서 400 이 나기 때문 */
const HAS_TRACKING_CHARACTER = /[^-\s]/;

/** 판별 합집합의 바탕 — `kind` 가 편집 종류가 아니면 여기서 걸린다 */
export class OrderEditInputBaseDto {
  @ApiProperty({ enum: ORDER_EDIT_KINDS })
  @IsIn(ORDER_EDIT_KINDS)
  kind: (typeof ORDER_EDIT_KINDS)[number];
}

export class AllocationTierEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['allocation_tier'] })
  @IsIn(['allocation_tier'])
  declare kind: 'allocation_tier';

  @ApiProperty({ enum: ALLOCATION_TIERS })
  @IsIn(ALLOCATION_TIERS)
  tier: AllocationTier;

  @ApiProperty({ required: false, type: [String], description: '비우면 주문 전체 — 살아 있는 항목 전부' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  fulfillmentOrderItemIds?: string[];
}

export class LineCompositionEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['line_composition'] })
  @IsIn(['line_composition'])
  declare kind: 'line_composition';

  @ApiProperty()
  @IsUUID()
  salesOrderLineId: string;

  @ApiProperty({ type: [LineCompositionItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LineCompositionItemDto)
  items: LineCompositionItemDto[];
}

export class SplitUnreservedEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['split_unreserved'] })
  @IsIn(['split_unreserved'])
  declare kind: 'split_unreserved';

  @ApiProperty()
  @IsUUID()
  shipmentId: string;
}

export class ShipmentMoveDto {
  @ApiProperty()
  @IsUUID()
  shipmentLineId: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  qty: number;
}

export class SplitEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['split'] })
  @IsIn(['split'])
  declare kind: 'split';

  @ApiProperty()
  @IsUUID()
  shipmentId: string;

  @ApiProperty({ type: [ShipmentMoveDto], description: '새 상자로 옮길 줄과 수량' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ShipmentMoveDto)
  moves: ShipmentMoveDto[];

  @ApiProperty({ required: false, description: '켜면 새 상자가 재고를 먼저 받는다' })
  @IsOptional()
  @IsBoolean()
  newBoxFillsFirst?: boolean;
}

export class DirectDeliveryEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['direct_delivery'] })
  @IsIn(['direct_delivery'])
  declare kind: 'direct_delivery';

  @ApiProperty()
  @IsUUID()
  shipmentId: string;

  @ApiProperty()
  @IsUUID()
  supplierId: string;

  @ApiProperty({ type: [ShipmentMoveDto], required: false, description: '넘길 줄과 수량 — 생략하면 상자째' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ShipmentMoveDto)
  moves?: ShipmentMoveDto[];

  // 송장은 택배사와 번호가 함께 있어야 한다 — 커널은 DTO 에서만 지킨다
  @ApiProperty({ enum: carrierEnum.enumValues, required: false })
  @ValidateIf((edit: DirectDeliveryEditDto) => edit.trackingNo !== undefined)
  @IsIn(carrierEnum.enumValues)
  carrier?: Carrier;

  @ApiProperty({ required: false })
  @ValidateIf((edit: DirectDeliveryEditDto) => edit.carrier !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(HAS_TRACKING_CHARACTER, { message: 'trackingNo must contain more than dashes and spaces' })
  trackingNo?: string;
}

export class DirectDeliveryDispatchEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['direct_delivery_dispatch'] })
  @IsIn(['direct_delivery_dispatch'])
  declare kind: 'direct_delivery_dispatch';

  @ApiProperty({ description: '공급처 상자' })
  @IsUUID()
  shipmentId: string;

  @ApiProperty({ enum: carrierEnum.enumValues })
  @IsIn(carrierEnum.enumValues)
  carrier: Carrier;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(HAS_TRACKING_CHARACTER, { message: 'trackingNo must contain more than dashes and spaces' })
  trackingNo: string;
}

export class DirectDeliveryReturnEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['direct_delivery_return'] })
  @IsIn(['direct_delivery_return'])
  declare kind: 'direct_delivery_return';

  @ApiProperty({ description: '창고로 되돌릴 공급처 상자' })
  @IsUUID()
  shipmentId: string;
}

export class RecipientEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['recipient'] })
  @IsIn(['recipient'])
  declare kind: 'recipient';

  @ApiProperty({ type: AddressDto, required: false, description: '새 배송지 — 비밀번호만 바꿀 때는 생략' })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressDto)
  recipientSnapshot?: AddressDto;

  // 배송지가 없으면 비밀번호가 있어야 한다 — 둘 다 없는 편집은 바꿀 것이 없다
  @ApiProperty({ required: false, description: '공동현관 비밀번호 — 배송지를 생략하면 필수' })
  @ValidateIf((edit: RecipientEditDto) => edit.recipientSnapshot == null || edit.entrancePassword !== undefined)
  @IsString()
  @MaxLength(100)
  @Matches(/\S/, { message: 'entrancePassword must not be blank' })
  entrancePassword?: string;
}

export class ConsolidateEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['consolidate'] })
  @IsIn(['consolidate'])
  declare kind: 'consolidate';

  @ApiProperty({ description: '보고 있는 주문의 상자 — 받는 분은 이 상자 것을 쓴다' })
  @IsUUID()
  shipmentId: string;

  @ApiProperty({ type: [String], description: '함께 합칠 다른 상자 — 후보는 consolidation-options 로 본다' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  withShipmentIds: string[];
}

export class CancelLineDto {
  @ApiProperty()
  @IsUUID()
  salesOrderLineId: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;
}

export class CancelEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['cancel'] })
  @IsIn(['cancel'])
  declare kind: 'cancel';

  @ApiProperty({ enum: CANCEL_EDIT_REASONS })
  @IsIn(CANCEL_EDIT_REASONS)
  cancelReason: CancelEditReason;

  @ApiProperty({
    type: [CancelLineDto],
    required: false,
    description: '줄일 줄과 수량 — 생략하면 주문 전체(발송 전 취소)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CancelLineDto)
  lines?: CancelLineDto[];

  @ApiProperty({
    required: false,
    minimum: 1,
    description: '이번 취소 품목에 이미 다른 경로로 돌려준 금액(원) — 자사몰 수량 줄이기만',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  alreadyRefundedAmount?: number;
}

// 줄마다 resendOfLineId·variantId 중 정확히 하나(사유에 맞는 쪽) — 둘을 함께 보는 검사 데코레이터가 없어 미리보기가 거절한다
export class SendExtraLineDto {
  @ApiProperty({ required: false, description: '다시 보낼 이 주문의 상품 줄 — 누락·파손 재발송' })
  @IsOptional()
  @IsUUID()
  resendOfLineId?: string;

  @ApiProperty({ required: false, description: '검색으로 고른 품목 — 샘플·서비스' })
  @IsOptional()
  @IsUUID()
  variantId?: string;

  @ApiProperty({ minimum: 1, maximum: 999 })
  @IsInt()
  @Min(1)
  @Max(999)
  quantity: number;
}

export class SendExtraEditDto extends OrderEditInputBaseDto {
  @ApiProperty({ enum: ['send_extra'] })
  @IsIn(['send_extra'])
  declare kind: 'send_extra';

  @ApiProperty({ enum: EXTRA_SEND_REASONS })
  @IsIn(EXTRA_SEND_REASONS)
  reason: ExtraSendReason;

  @ApiProperty({ type: [SendExtraLineDto], description: '0원으로 더 보낼 줄 — 새 작성 중 상자 하나에 담긴다' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SendExtraLineDto)
  lines: SendExtraLineDto[];
}

export type OrderEditInputDto =
  | AllocationTierEditDto
  | LineCompositionEditDto
  | SplitUnreservedEditDto
  | SplitEditDto
  | DirectDeliveryEditDto
  | DirectDeliveryDispatchEditDto
  | DirectDeliveryReturnEditDto
  | RecipientEditDto
  | ConsolidateEditDto
  | CancelEditDto
  | SendExtraEditDto;

const EDIT_TYPE_OPTIONS: TypeOptions = {
  discriminator: {
    property: 'kind',
    subTypes: [
      { value: AllocationTierEditDto, name: 'allocation_tier' },
      { value: LineCompositionEditDto, name: 'line_composition' },
      { value: SplitUnreservedEditDto, name: 'split_unreserved' },
      { value: SplitEditDto, name: 'split' },
      { value: DirectDeliveryEditDto, name: 'direct_delivery' },
      { value: DirectDeliveryDispatchEditDto, name: 'direct_delivery_dispatch' },
      { value: DirectDeliveryReturnEditDto, name: 'direct_delivery_return' },
      { value: RecipientEditDto, name: 'recipient' },
      { value: ConsolidateEditDto, name: 'consolidate' },
      { value: CancelEditDto, name: 'cancel' },
      { value: SendExtraEditDto, name: 'send_extra' },
    ],
  },
  keepDiscriminatorProperty: true,
};

@ApiExtraModels(
  AllocationTierEditDto,
  LineCompositionEditDto,
  SplitUnreservedEditDto,
  SplitEditDto,
  DirectDeliveryEditDto,
  DirectDeliveryDispatchEditDto,
  DirectDeliveryReturnEditDto,
  RecipientEditDto,
  ConsolidateEditDto,
  CancelEditDto,
  SendExtraEditDto,
)
export class OrderEditPreviewRequestDto {
  @ApiProperty()
  @IsUUID()
  salesOrderId: string;

  @ApiProperty({
    description: '편집 하나 — `kind` 로 갈린다',
    oneOf: [
      { $ref: getSchemaPath(AllocationTierEditDto) },
      { $ref: getSchemaPath(LineCompositionEditDto) },
      { $ref: getSchemaPath(SplitUnreservedEditDto) },
      { $ref: getSchemaPath(SplitEditDto) },
      { $ref: getSchemaPath(DirectDeliveryEditDto) },
      { $ref: getSchemaPath(DirectDeliveryDispatchEditDto) },
      { $ref: getSchemaPath(DirectDeliveryReturnEditDto) },
      { $ref: getSchemaPath(RecipientEditDto) },
      { $ref: getSchemaPath(ConsolidateEditDto) },
      { $ref: getSchemaPath(CancelEditDto) },
      { $ref: getSchemaPath(SendExtraEditDto) },
    ],
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderEditInputBaseDto, EDIT_TYPE_OPTIONS)
  edit: OrderEditInputDto;
}

@ApiExtraModels(
  AllocationTierEditDto,
  LineCompositionEditDto,
  SplitUnreservedEditDto,
  SplitEditDto,
  DirectDeliveryEditDto,
  DirectDeliveryDispatchEditDto,
  DirectDeliveryReturnEditDto,
  RecipientEditDto,
  ConsolidateEditDto,
  CancelEditDto,
  SendExtraEditDto,
)
export class OrderEditApplyRequestDto extends ShipmentCommandReasonDto {
  /** 편집 기록 `reason_code` 칸이 varchar(96) 이다 */
  @IsString()
  @IsOptional()
  @MaxLength(96)
  declare reasonCode?: string;

  /** `shipment_operations.reason` 이 varchar(500) 이고 줄 직배 넘기기는 «직배로 돌리기 — » 를 앞에 붙인다 */
  @IsString()
  @IsNotEmpty()
  @MaxLength(480)
  declare reason: string;

  @ApiProperty()
  @IsUUID()
  salesOrderId: string;

  @ApiProperty({
    description: '편집 하나 — `kind` 로 갈린다',
    oneOf: [
      { $ref: getSchemaPath(AllocationTierEditDto) },
      { $ref: getSchemaPath(LineCompositionEditDto) },
      { $ref: getSchemaPath(SplitUnreservedEditDto) },
      { $ref: getSchemaPath(SplitEditDto) },
      { $ref: getSchemaPath(DirectDeliveryEditDto) },
      { $ref: getSchemaPath(DirectDeliveryDispatchEditDto) },
      { $ref: getSchemaPath(DirectDeliveryReturnEditDto) },
      { $ref: getSchemaPath(RecipientEditDto) },
      { $ref: getSchemaPath(ConsolidateEditDto) },
      { $ref: getSchemaPath(CancelEditDto) },
      { $ref: getSchemaPath(SendExtraEditDto) },
    ],
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderEditInputBaseDto, EDIT_TYPE_OPTIONS)
  edit: OrderEditInputDto;

  @ApiProperty({ description: '미리보기의 token' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  previewToken: string;
}

export class OrderEditEffectDto {
  @ApiProperty({ description: '사람이 읽는 결과 한 줄' }) text: string;
  @ApiProperty({ enum: ['neutral', 'gain', 'loss'] }) tone: 'neutral' | 'gain' | 'loss';
}

export class OrderEditRefusalDto {
  @ApiProperty({ description: '`ORDER_EDIT_*` 거절 코드' }) code: string;
  @ApiProperty() message: string;
}

export class OrderEditPreviewResponseDto {
  @ApiProperty({ enum: ORDER_EDIT_KINDS }) kind: (typeof ORDER_EDIT_KINDS)[number];
  @ApiProperty({ description: '적용할 수 있나' }) allowed: boolean;
  @ApiProperty({ type: OrderEditRefusalDto, nullable: true }) refusal: OrderEditRefusalDto | null;
  @ApiProperty({ nullable: true, type: String, description: '적용 때 그대로 보내는 값 — 거절이면 null' })
  token: string | null;
  @ApiProperty({ type: [OrderEditEffectDto] }) effects: OrderEditEffectDto[];
}

export class OrderEditApplyResponseDto {
  @ApiProperty({ enum: ORDER_EDIT_KINDS }) kind: (typeof ORDER_EDIT_KINDS)[number];
  @ApiProperty({ description: '편집 기록 id' }) amendmentId: string;
  @ApiProperty({ type: [String], description: '같은 편집이 닿은 다른 주문의 편집 기록 id' })
  relatedAmendmentIds: string[];
  @ApiProperty({ example: 'applied', description: '기록 상태 — 자사몰 취소는 settling(정산 중)' }) status: string;
  @ApiProperty({ type: [OrderEditEffectDto] }) effects: OrderEditEffectDto[];
}

/** 응답 유실 뒤 같은 키로 조회한다. 키와 편집 원문은 URL에 넣지 않는다. */
export class OrderEditOutcomeRequestDto {
  @ApiProperty()
  @IsUUID()
  salesOrderId: string;

  @ApiProperty({ enum: ORDER_EDIT_KINDS })
  @IsIn(ORDER_EDIT_KINDS)
  kind: (typeof ORDER_EDIT_KINDS)[number];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  idempotencyKey: string;
}

export class OrderEditOutcomeResponseDto {
  @ApiProperty({ enum: ['unknown', 'applied', 'pending'] })
  state: 'unknown' | 'applied' | 'pending';

  @ApiProperty({ type: String, nullable: true })
  amendmentId: string | null;
}
