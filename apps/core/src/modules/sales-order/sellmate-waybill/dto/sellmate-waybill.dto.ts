// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SellmateWaybillRowDto {
  @ApiProperty({ description: '엑셀 행 번호', example: 2 })
  @IsInt()
  @Min(1)
  line!: number;

  @ApiProperty({ example: '20261203-8036' })
  @IsString()
  @MaxLength(64)
  orderNo!: string;

  @ApiProperty({ example: '한진택배' })
  @IsString()
  @MaxLength(32)
  carrier!: string;

  @ApiProperty({ example: '537995363920' })
  @IsString()
  @MaxLength(128)
  trackingNo!: string;
}

export class SellmateWaybillUploadDto {
  @ApiProperty({ example: '아몬드영_발송파일_0_20261203_184006.xls' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({ type: [SellmateWaybillRowDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SellmateWaybillRowDto)
  rows!: SellmateWaybillRowDto[];
}

export class SellmateWaybillCountsDto {
  @ApiProperty({ description: '붙거나 이미 붙은 주문 수' })
  orders!: number;

  @ApiProperty({ description: '송장 줄 수(같은 주문·송장 줄은 하나로)' })
  waybills!: number;

  @ApiProperty()
  attach!: number;

  @ApiProperty()
  unchanged!: number;

  @ApiProperty()
  error!: number;
}

export class SellmateWaybillPreviewRowDto {
  @ApiProperty()
  line!: number;

  @ApiProperty()
  orderNo!: string;

  @ApiProperty()
  carrier!: string;

  @ApiProperty()
  trackingNo!: string;

  @ApiProperty({ enum: ['attach', 'unchanged', 'error'] })
  verdict!: 'attach' | 'unchanged' | 'error';

  @ApiPropertyOptional({
    enum: [
      'ORDER_NO_UNREADABLE',
      'ORDER_NOT_FOUND',
      'ORDER_CANCELLED',
      'TRACKING_MISSING',
      'CARRIER_UNKNOWN',
      'TRACKING_TAKEN',
      'TRACKING_IN_WMS',
    ],
    nullable: true,
  })
  error!: string | null;
}

export class SellmateWaybillPreviewDto {
  @ApiProperty({ type: SellmateWaybillCountsDto })
  counts!: SellmateWaybillCountsDto;

  @ApiProperty({ type: [SellmateWaybillPreviewRowDto], description: '오류 줄이 앞' })
  rows!: SellmateWaybillPreviewRowDto[];
}

export class SellmateWaybillApplyDto {
  @ApiProperty()
  uploadId!: string;

  @ApiProperty({ type: SellmateWaybillCountsDto })
  counts!: SellmateWaybillCountsDto;
}

export class SellmateWaybillUploadLogDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  fileName!: string;

  @ApiPropertyOptional({ nullable: true })
  uploadedByName!: string | null;

  @ApiProperty()
  orderCount!: number;

  @ApiProperty()
  waybillCount!: number;

  @ApiProperty()
  errorCount!: number;

  @ApiProperty()
  createdAt!: Date;
}
