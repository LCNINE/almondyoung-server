import { ApiProperty } from '@nestjs/swagger';

export class StockHoldReasonItemDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true }) excludedReason: string | null;
  @ApiProperty({ nullable: true }) excludedAt: string | null;
}

export class StockHoldReasonOrderDto {
  @ApiProperty({ nullable: true }) holdReason: string | null;
  @ApiProperty({ nullable: true }) holdUntil: string | null;
  @ApiProperty({ nullable: true }) holdSetAt: string | null;
}

export class StockHoldReasonDto {
  @ApiProperty() shipmentId: string;
  @ApiProperty() fulfillmentOrderId: string;
  @ApiProperty({ type: [StockHoldReasonItemDto] }) items: StockHoldReasonItemDto[];
  @ApiProperty({ type: StockHoldReasonOrderDto }) order: StockHoldReasonOrderDto;
}
