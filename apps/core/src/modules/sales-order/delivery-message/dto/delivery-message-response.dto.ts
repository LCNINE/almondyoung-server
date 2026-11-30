import { ApiProperty } from '@nestjs/swagger';
import { salesChannelEnum } from '../../schema/sales-order.schema';

export class DeliveryMessageItemDto {
  @ApiProperty()
  salesOrderId!: string;

  @ApiProperty()
  orderNo!: string;

  @ApiProperty({ enum: salesChannelEnum.enumValues })
  salesChannel!: (typeof salesChannelEnum.enumValues)[number];

  @ApiProperty()
  orderDate!: Date;

  @ApiProperty({ type: String, nullable: true })
  customerName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  recipientName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  firstProductName!: string | null;

  @ApiProperty({ description: '주문 줄 수' })
  productCount!: number;

  @ApiProperty({ description: '주문 줄 수량 합' })
  totalQty!: number;

  @ApiProperty({ description: '공동현관 비밀번호를 가린 배송메시지' })
  note!: string;

  @ApiProperty()
  entranceHidden!: boolean;
}

export class DeliveryMessagePageDto {
  @ApiProperty({ description: '조건에 맞는 메시지 있는 주문 수(강조 여부 무관)' })
  total!: number;

  @ApiProperty({ description: '그중 강조 문구가 있는 주문 수' })
  highlightedTotal!: number;

  @ApiProperty({ description: '이번 목록의 전체 수' })
  matchedTotal!: number;

  @ApiProperty({ type: [String] })
  highlightPhrases!: string[];

  @ApiProperty({ type: [DeliveryMessageItemDto] })
  items!: DeliveryMessageItemDto[];
}
