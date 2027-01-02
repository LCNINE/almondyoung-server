import { ReceiptActionBlockReason, RECEIPT_ACTION_BLOCK_REASONS } from './inbound-receipt-state.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class PutawayPendingItemDto {
  @ApiProperty({ enum: ['direct', 'purchase_order', 'inbound_shipment'] })
  source: 'direct' | 'purchase_order' | 'inbound_shipment';

  @ApiProperty()
  canPutaway: boolean;

  @ApiProperty({ enum: RECEIPT_ACTION_BLOCK_REASONS, nullable: true })
  putawayBlockReason: ReceiptActionBlockReason | null;

  @ApiProperty({ description: '입고 라인 ID' })
  lineId: string;

  @ApiProperty({ description: '입고 회차 ID' })
  receiptId: string;

  @ApiProperty({ description: '입고 라인 수량', example: 50 })
  receivedQty: number;

  @ApiProperty({ description: 'SKU ID' })
  skuId: string;

  @ApiProperty({ description: '상품 묶음 이름. 묶음이 없으면 SKU 이름', example: '무선마우스' })
  productName: string;

  @ApiProperty({ description: 'SKU 이름', example: '무선마우스 블랙' })
  skuName: string;

  @ApiProperty({ description: 'SKU 코드', example: 'MOUSE-BK-01' })
  skuCode: string;

  @ApiProperty({ description: '미적치 잔량', example: 20 })
  pendingQty: number;

  @ApiProperty({ description: '출발지 로케이션 ID', type: String, nullable: true })
  originLocationId: string | null;

  @ApiProperty({ description: '출발지 로케이션 코드', type: String, nullable: true, example: 'zone-inbound-default' })
  originLocationCode: string | null;

  @ApiProperty({ description: '입고 시각 (ISO)', example: '2026-07-26T00:14:00.000Z' })
  receivedAt: string;

  @ApiProperty({
    description: 'SKU 사진 파일 ID (대표 사진부터). 옛 서버는 보내지 않는다',
    type: [String],
    required: false,
  })
  imageFileIds?: string[];

  @ApiProperty({
    description:
      '이 창고의 정해진 선반 코드 — 쓰는 평소 선반, 없으면 등록된 선반으로 읽히는 가져온 상품위치. 없으면 null, 옛 서버는 보내지 않는다',
    type: String,
    nullable: true,
    required: false,
    example: 'A-01-01',
  })
  usualLocationCode?: string | null;

  @ApiProperty({
    description: '대표 바코드. 없으면 null, 옛 서버는 보내지 않는다',
    type: String,
    nullable: true,
    required: false,
    example: '8801234567890',
  })
  barcode?: string | null;

  @ApiProperty({
    description: '평소 선반이 비어 있어 이번 적치로 정할 수 있다. 옛 서버는 보내지 않는다',
    required: false,
  })
  canRememberUsual?: boolean;
}

export class PutawayPendingListDto {
  @ApiProperty({
    description: '반환된 건수 (LIMIT 이 걸리면 실제 백로그보다 작을 수 있다 — truncated 로 확인)',
    example: 2,
  })
  total: number;

  @ApiProperty({ description: 'LIMIT(200)에 걸려 잘렸는지 여부. true 면 백로그가 더 있다.', example: false })
  truncated: boolean;

  @ApiProperty({ description: '다음 페이지 토큰. 더 없으면 null', type: String, nullable: true })
  nextCursor: string | null;

  @ApiProperty({ description: '적치 대기 라인', type: [PutawayPendingItemDto] })
  items: PutawayPendingItemDto[];
}

export class TodayPutawayItemDto {
  @ApiProperty() workLogId: string;
  @ApiProperty() at: Date;
  @ApiProperty() lineId: string;
  @ApiProperty() skuId: string;
  @ApiProperty() skuName: string;
  @ApiProperty() skuCode: string;
  @ApiProperty() quantity: number;
  @ApiProperty() toLocationId: string;
  @ApiProperty() toLocationCode: string;
  @ApiPropertyOptional({ enum: ['scan', 'typed', 'picked'], nullable: true }) shelfInput:
    | 'scan'
    | 'typed'
    | 'picked'
    | null;
  @ApiProperty() canceled: boolean;
  @ApiProperty({ description: '지금 취소할 수 있는지 — 취소 안 했고 선반에 그만큼 남아 있을 때' }) canCancel: boolean;
}

export class TodayPutawayListDto {
  @ApiProperty({ type: [TodayPutawayItemDto] }) items: TodayPutawayItemDto[];
}
