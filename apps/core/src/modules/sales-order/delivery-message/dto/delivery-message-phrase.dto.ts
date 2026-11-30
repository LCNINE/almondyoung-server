import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

export class CreateDeliveryMessagePhraseDto {
  @ApiProperty({ description: '강조할 문구(2~30자, 숫자·#·* 없이)' })
  @IsString()
  phrase!: string;
}

export class DeliveryMessagePhraseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  phrase!: string;
}
