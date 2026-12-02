import { ApiProperty } from '@nestjs/swagger';

export class OrderStepRemainingResponseDto {
  @ApiProperty({ description: '1-2 자동매칭: 오늘 주문 중 재고 연결 안 된 상품 수' })
  matching!: number;

  @ApiProperty({ description: '4-1 출고 진행: 끝나지 않은(생성됨·피킹 중) 출고 차수' })
  outboundBatches!: number;
}
