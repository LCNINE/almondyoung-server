import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class StartRefundWaitDto {
  @ApiProperty({ description: '전액 환불할 결제의 Wallet 결제 intent ID' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  intentId: string;
}

export class RefundWaitBatchDto {
  @ApiProperty() id: string;
  @ApiProperty() batchNumber: string;
}

export class RefundWaitDto {
  @ApiProperty() salesOrderId: string;
  @ApiProperty() requestedAt: string;

  @ApiProperty({ enum: ['pending', 'failed', 'not_sent', 'unknown', 'completed'] })
  refundState: 'pending' | 'failed' | 'not_sent' | 'unknown' | 'completed';

  @ApiProperty({
    enum: ['cancelled', 'shipped', 'released', 'not_sent'],
    nullable: true,
    description: '없으면 기다리는 중',
  })
  outcome: 'cancelled' | 'shipped' | 'released' | 'not_sent' | null;

  @ApiProperty({ description: '지금 발송 보류가 걸린 출고주문이 있는가(사람이 건 보류 포함)' })
  held: boolean;

  @ApiProperty({ type: [RefundWaitBatchDto], description: '이미 배치에 들어 있어 보류로 멈추지 못한 상자의 배치' })
  runningBatches: RefundWaitBatchDto[];

  @ApiProperty({ description: '셀메이트나 공급처가 보내는 상자가 있어 여기서 멈출 수 없는가' })
  shipsElsewhere: boolean;

  @ApiProperty({ nullable: true, description: '환불은 끝났는데 주문 취소가 거절됐을 때의 까닭' })
  lastError: string | null;
}

export class RefundWaitResponseDto {
  @ApiProperty({ type: RefundWaitDto, nullable: true, description: '멈추거나 취소할 주문이 없으면 null' })
  wait: RefundWaitDto | null;
}
