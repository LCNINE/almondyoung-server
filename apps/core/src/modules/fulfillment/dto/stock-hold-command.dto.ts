import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import { ShipmentCommandReasonDto } from './shipment-planning.dto';

export class ShipHoldDateDto extends ShipmentCommandReasonDto {
  @ApiProperty({ required: false, description: '이 날 한국 시각 0시에 자동 해제된다. YYYY-MM-DD. 없으면 무기한' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  until?: string;
}

export class AllocationExclusionResultDto {
  @ApiProperty() shipmentId: string;
  @ApiProperty() changedItems: number;
}

export class ShipHoldResultDto {
  @ApiProperty() shipmentId: string;
  @ApiProperty() changedOrders: number;
  @ApiProperty({ nullable: true }) holdUntil: string | null;
}
