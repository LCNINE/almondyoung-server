import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class StationWaybillCommandDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  trackingNo: string;

  @ApiProperty()
  @IsUUID()
  warehouseId: string;
}

export class StationWaybillCommandResultDto {
  @ApiProperty()
  trackingNo: string;

  @ApiProperty()
  recipientMasked: string;
}
