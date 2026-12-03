import { ApiProperty } from '@nestjs/swagger';
import type { AllocationTier } from '../stock-allocation/allocate';

export class StockHoldCurrentItemDto {
  @ApiProperty() id: string;
  @ApiProperty() fulfillmentOrderId: string;
  @ApiProperty({ enum: ['priority', 'normal', 'low', 'hold'] }) tier: AllocationTier;
  @ApiProperty({ description: '#1542 배정 제외 여부. 기존 hold 등급만으로는 true가 되지 않는다' }) excluded: boolean;
  @ApiProperty({ enum: ['priority', 'normal', 'low', 'hold'], nullable: true })
  excludedPreviousTier: AllocationTier | null;
  @ApiProperty({ nullable: true, description: '자유입력 사유는 현재 상태 조회에서 기본 비노출(null)' })
  excludedReason: string | null;
  @ApiProperty({ nullable: true }) excludedAt: string | null;
}

export class StockHoldCurrentOrderDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true, description: '현재 시각에 유효한 발송 보류 종료 시각' }) holdUntil: string | null;
  @ApiProperty({ nullable: true, description: '자유입력 사유는 현재 상태 조회에서 기본 비노출(null)' })
  holdReason: string | null;
  @ApiProperty({ nullable: true }) holdSetAt: string | null;
}

/** #1542 전용 제외 표시와 기존 재고 배정 `hold` 등급을 구별한 읽기 응답. */
export class StockHoldCurrentDto {
  @ApiProperty() shipmentId: string;
  @ApiProperty() status: string;
  @ApiProperty({ type: [StockHoldCurrentItemDto] }) items: StockHoldCurrentItemDto[];
  @ApiProperty({ type: [StockHoldCurrentOrderDto] }) orders: StockHoldCurrentOrderDto[];
}
