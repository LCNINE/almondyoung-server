import { ApiProperty } from '@nestjs/swagger';

export class ReservationDto {
  @ApiProperty({
    description: '예약 ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  id: string;

  @ApiProperty({
    description: '예약 대상 타입',
    enum: ['SHIPMENT_LINE'],
    example: 'SHIPMENT_LINE',
  })
  targetType: 'SHIPMENT_LINE';

  @ApiProperty({
    description: '예약 대상 ID',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  targetId: string;

  @ApiProperty({
    description: 'SKU ID',
    example: '550e8400-e29b-41d4-a716-446655440002',
  })
  skuId: string;

  @ApiProperty({
    description: '창고 ID',
    example: '550e8400-e29b-41d4-a716-446655440003',
  })
  warehouseId: string;

  @ApiProperty({
    description: '예약 수량',
    example: 10,
  })
  quantity: number;

  @ApiProperty({
    description: '예약 상태',
    enum: ['confirmed', 'released'],
    example: 'confirmed',
  })
  status: string;

  @ApiProperty({
    description: '예약이 걸린 상자 줄 ID',
    example: '550e8400-e29b-41d4-a716-446655440004',
  })
  shipmentLineId: string;

  @ApiProperty({
    description: '상자 줄 예약이면 그 줄의 출고주문 — 순위 명령의 대상. 줄이나 항목을 못 찾으면 null',
    example: '550e8400-e29b-41d4-a716-446655440005',
    nullable: true,
    type: String,
  })
  fulfillmentOrderId: string | null;

  @ApiProperty({
    description: '예약 사유',
    example: 'Customer order reservation',
    nullable: true,
  })
  reason: string | null;

  @ApiProperty({
    description: '예약 상태의 사유(해제·무효화 까닭)',
    example: 'shipment_cancelled',
    nullable: true,
    type: String,
  })
  stateReason: string | null;

  @ApiProperty({
    description: '예약이 무효로 판정된 일시',
    example: '2025-10-20T08:15:00Z',
    nullable: true,
    type: Date,
  })
  invalidatedAt: Date | null;

  @ApiProperty({
    description: '생성 일시',
    example: '2025-10-20T08:00:00Z',
  })
  createdAt: Date;

  @ApiProperty({
    description: '수정 일시',
    example: '2025-10-20T08:30:00Z',
  })
  updatedAt: Date;
}

export class ReservationSummaryTargetDto {
  @ApiProperty({
    description: '대상 타입',
    example: 'SHIPMENT_LINE',
  })
  targetType: string;

  @ApiProperty({
    description: '대상 ID',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  targetId: string;

  @ApiProperty({
    description: '수량',
    example: 10,
  })
  quantity: number;
}

export class ReservationSummaryDto {
  @ApiProperty({
    description: 'SKU ID',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  skuId: string;

  @ApiProperty({
    description: '창고 ID',
    example: '550e8400-e29b-41d4-a716-446655440002',
  })
  warehouseId: string;

  @ApiProperty({
    description: '총 예약 수량',
    example: 50,
  })
  totalReserved: number;

  @ApiProperty({
    description: '대상별 예약 현황',
    type: [ReservationSummaryTargetDto],
  })
  byTarget: ReservationSummaryTargetDto[];
}
