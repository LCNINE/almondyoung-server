import { ApiProperty } from '@nestjs/swagger';

export class FulfillmentOrderReservationDto {
  @ApiProperty({ format: 'uuid' }) reservationId!: string;
  @ApiProperty({ format: 'uuid' }) shipmentLineId!: string;
  @ApiProperty({ format: 'uuid' }) boxId!: string;
  @ApiProperty() boxStatus!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) skuId!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ enum: ['confirmed'] }) status!: 'confirmed';
  @ApiProperty({ enum: [true] }) countsTowardAvailability!: true;
  @ApiProperty({ type: [String] }) attentionReasons!: string[];
}

export class FulfillmentOrderReservationsResponseDto {
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty() fulfillmentStatus!: string;
  @ApiProperty({ type: [FulfillmentOrderReservationDto] }) items!: FulfillmentOrderReservationDto[];
  @ApiProperty() total!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
}
