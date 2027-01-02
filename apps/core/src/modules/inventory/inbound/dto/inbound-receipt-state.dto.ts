import { ApiProperty } from '@nestjs/swagger';

export const RECEIPT_ACTION_BLOCK_REASONS = [
  'CANCELED',
  'ALREADY_PUTAWAY',
  'RETURN_EXISTS',
  'NOT_TODAY',
  'NOT_STAGING_ORIGIN',
  'ORIGIN_STOCK_INCONSISTENT',
  'MISSING_ORIGIN_OR_EVENT',
  'NOTHING_PENDING',
] as const;
export type ReceiptActionBlockReason = (typeof RECEIPT_ACTION_BLOCK_REASONS)[number];

export class ReceiptReservationHolderDto {
  @ApiProperty({ type: String, nullable: true }) orderNo: string | null;
  @ApiProperty() quantity: number;
}

export class ReceiptCancelReservationsDto {
  @ApiProperty() orderCount: number;
  @ApiProperty() quantity: number;
  @ApiProperty({ description: '남은 수량을 모두 취소할 때 모자라는 수량. heldBy 주문이 이미 출고 준비에 들어갔다' })
  missingQty: number;
  @ApiProperty({ type: [ReceiptReservationHolderDto] }) heldBy: ReceiptReservationHolderDto[];
}

export class ReceiptLineState {
  @ApiProperty() lineId: string;
  @ApiProperty() receiptId: string;
  @ApiProperty() warehouseId: string;
  @ApiProperty({ enum: ['direct', 'purchase_order', 'inbound_shipment'] }) source:
    | 'direct'
    | 'purchase_order'
    | 'inbound_shipment';
  @ApiProperty({ enum: ['posted', 'voided'] }) receiptStatus: 'posted' | 'voided';
  @ApiProperty() skuId: string;
  @ApiProperty() skuCode: string;
  @ApiProperty() skuName: string;
  @ApiProperty({ type: String, nullable: true }) originLocationId: string | null;
  @ApiProperty({ type: String, nullable: true }) originLocationCode: string | null;
  @ApiProperty() quantity: number;
  @ApiProperty() putawayFromOriginQty: number;
  @ApiProperty() canceledQty: number;
  @ApiProperty() returnedQty: number;
  @ApiProperty() pendingQty: number;
  @ApiProperty() canPutaway: boolean;
  @ApiProperty({ enum: RECEIPT_ACTION_BLOCK_REASONS, nullable: true })
  putawayBlockReason: ReceiptActionBlockReason | null;
  @ApiProperty() canCancel: boolean;
  @ApiProperty({ enum: RECEIPT_ACTION_BLOCK_REASONS, nullable: true })
  cancelBlockReason: ReceiptActionBlockReason | null;
  @ApiProperty({ description: '지금 취소할 수 있는 수량. 작업 중인 주문이 잡은 수량을 뺀 값' })
  cancelableQty: number;
  @ApiProperty({ description: '지금 회송할 수 있는 수량. 작업 중인 주문이 잡은 수량을 뺀 값' })
  returnableQty: number;
  @ApiProperty({
    required: false,
    nullable: true,
    type: () => ReceiptCancelReservationsDto,
    description:
      '남은 수량을 모두 취소하면 다시 재고를 기다리게 되는 주문. 단건 상태 조회에만 있고, 취소할 수 없는 입고면 null',
  })
  cancelReservations?: ReceiptCancelReservationsDto | null;
  // 단건 상태 조회에만 싣는다 — 적치 창이 대상지를 미리 채우고 평소 선반을 정할지 묻는 데 쓴다.
  @ApiProperty({ type: String, nullable: true, required: false })
  usualLocationId?: string | null;
  @ApiProperty({ type: String, nullable: true, required: false })
  usualLocationCode?: string | null;
  @ApiProperty({ required: false, description: '평소 선반이 비어 있어 적치하며 정할 수 있다' })
  canRememberUsual?: boolean;
}
