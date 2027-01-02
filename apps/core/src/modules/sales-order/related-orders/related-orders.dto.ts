import { ApiProperty } from '@nestjs/swagger';

export class RelatedOrderDto {
  @ApiProperty() salesOrderId!: string;
  @ApiProperty({ nullable: true, type: String }) displayOrderNo!: string | null;
  @ApiProperty() channelOrderId!: string;
  @ApiProperty() salesChannel!: string;
  @ApiProperty() orderedAt!: string;
  @ApiProperty({ nullable: true, type: Number }) totalAmount!: number | null;
  @ApiProperty() phase!: string;
  @ApiProperty() sameAddress!: boolean;
  @ApiProperty({ enum: ['customer', 'phone'] }) matchedBy!: string;
}

export class RelatedOrdersPageDto {
  @ApiProperty({ type: [RelatedOrderDto] }) items!: RelatedOrderDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty({ nullable: true, enum: ['masked', 'unavailable'] }) phoneMatchUnavailable!: string | null;
}
