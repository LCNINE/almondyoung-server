import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReservationOrderCandidateDto {
  @ApiProperty({ format: 'uuid' }) salesOrderId!: string;
  @ApiPropertyOptional({ nullable: true }) displayOrderNo!: string | null;
  @ApiProperty() channelOrderId!: string;
  @ApiProperty() salesChannel!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) fulfillmentOrderId!: string | null;
  @ApiPropertyOptional({ nullable: true }) fulfillmentStatus!: string | null;
}

export class ReservationOrderCandidatesResponseDto {
  @ApiProperty({ type: [ReservationOrderCandidateDto] }) items!: ReservationOrderCandidateDto[];
  @ApiProperty() total!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
}
