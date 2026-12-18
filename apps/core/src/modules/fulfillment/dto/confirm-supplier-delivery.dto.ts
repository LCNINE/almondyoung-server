import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class ConfirmSupplierDeliveryDto {
  @ApiProperty({ description: '배송 확인 근거', maxLength: 1000 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  evidence: string;
}
