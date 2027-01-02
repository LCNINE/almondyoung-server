// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  IsObject,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SellmateWaybillRowItemDto {
  @ApiProperty({ example: '속눈썹 영양제' })
  @IsString()
  @MaxLength(500)
  productName!: string;

  @ApiProperty({ example: '블랙 / 10mm' })
  @IsString()
  @MaxLength(500)
  option!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity!: number;
}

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

  @ApiPropertyOptional({
    type: [SellmateWaybillRowItemDto],
    description: '이 송장에 담긴 상품(파일에서 읽지 못했으면 생략)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SellmateWaybillRowItemDto)
  items?: SellmateWaybillRowItemDto[];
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
      'ORDER_HAS_WMS_WAYBILL',
      'TRACKING_VOIDED',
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

  @ApiProperty({ description: '담긴 상품을 알 수 없는 송장 수. 그 주문은 전체가 배송 중으로 보인다' })
  unknownItemWaybills!: number;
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

const CORRECTION_KINDS = ['void', 'restore', 'replace', 'reassign'] as const;

export class SellmateWaybillCorrectionRequestDto {
  @ApiProperty({
    enum: CORRECTION_KINDS,
    description: '무효·복구·교체(같은 주문, 새 번호·택배사)·옮기기(다른 주문, 같은 번호)',
  })
  @IsIn(CORRECTION_KINDS)
  kind!: (typeof CORRECTION_KINDS)[number];

  @ApiProperty({ description: '정정할 업로드 송장 id' })
  @IsUUID()
  waybillId!: string;

  @ApiPropertyOptional({ description: '교체: 새 송장번호', example: '537995363920' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  trackingNo?: string;

  @ApiPropertyOptional({ description: '교체: 새 택배사 이름(없으면 그대로)', example: '한진택배' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  carrier?: string;

  @ApiPropertyOptional({ description: '옮기기: 받을 자사몰 주문번호', example: '20261203-8036' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderNo?: string;

  @ApiProperty({ description: '사유(필수)', example: '다른 주문의 번호를 붙였다' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class SellmateWaybillCorrectionResultDto {
  @ApiProperty()
  correctionId!: string;

  @ApiProperty({ enum: CORRECTION_KINDS })
  kind!: (typeof CORRECTION_KINDS)[number];

  @ApiProperty({ description: '정정한 업로드 송장 id' })
  waybillId!: string;

  @ApiPropertyOptional({ nullable: true, description: '교체·옮기기가 만든 새 업로드 송장 id' })
  newWaybillId!: string | null;

  @ApiProperty({ description: '같은 요청 키로 이미 적용된 정정을 돌려준 것인가' })
  replayed!: boolean;
}

export class SellmateWaybillCorrectionLogDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: CORRECTION_KINDS })
  kind!: (typeof CORRECTION_KINDS)[number];

  @ApiProperty()
  waybillId!: string;

  @ApiPropertyOptional({ nullable: true })
  newWaybillId!: string | null;

  @ApiProperty()
  fromSalesOrderId!: string;

  @ApiPropertyOptional({ nullable: true })
  toSalesOrderId!: string | null;

  @ApiProperty()
  fromCarrier!: string;

  @ApiProperty()
  fromTrackingNo!: string;

  @ApiPropertyOptional({ nullable: true })
  toCarrier!: string | null;

  @ApiPropertyOptional({ nullable: true })
  toTrackingNo!: string | null;

  @ApiProperty()
  reason!: string;

  @ApiPropertyOptional({ nullable: true })
  actorName!: string | null;

  @ApiProperty()
  createdAt!: Date;
}

export class SellmateUploadedWaybillDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  carrier!: string;

  @ApiProperty()
  trackingNo!: string;

  @ApiProperty()
  createdAt!: Date;

  @ApiPropertyOptional({ nullable: true, description: '무효가 된 시각 — 있으면 현재 배송이 아니다' })
  voidedAt!: Date | null;
}

export class SellmateOrderCorrectionLogDto extends SellmateWaybillCorrectionLogDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: '원 주문의 고객 주문번호(display)' })
  fromOrderNo!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '옮겨 간 주문의 고객 주문번호(display). 옮기기가 아니면 null',
  })
  toOrderNo!: string | null;
}

export class SellmateOrderWaybillsDto {
  @ApiProperty({ type: [SellmateUploadedWaybillDto], description: '무효 포함, 올린 순' })
  waybills!: SellmateUploadedWaybillDto[];

  @ApiProperty({ type: [SellmateOrderCorrectionLogDto], description: '최근 정정이 앞' })
  corrections!: SellmateOrderCorrectionLogDto[];
}
