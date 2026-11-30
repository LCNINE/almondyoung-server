import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { salesChannelEnum } from '../../schema/sales-order.schema';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const DELIVERY_MESSAGE_STAGES = ['all', 'before_waybill', 'after_waybill'] as const;
export type DeliveryMessageStage = (typeof DELIVERY_MESSAGE_STAGES)[number];

export const DELIVERY_MESSAGE_KEYWORD_TYPES = ['all', 'orderNo', 'recipient'] as const;
export type DeliveryMessageKeywordType = (typeof DELIVERY_MESSAGE_KEYWORD_TYPES)[number];

export class ListDeliveryMessagesQueryDto {
  @ApiProperty({ description: '주문일 시작 (KST, YYYY-MM-DD)' })
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  from!: string;

  @ApiProperty({ description: '주문일 끝 (KST, YYYY-MM-DD, 포함). 시작일부터 최대 92일' })
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  to!: string;

  @ApiPropertyOptional({ enum: salesChannelEnum.enumValues })
  @IsOptional()
  @IsIn(salesChannelEnum.enumValues)
  salesChannel?: (typeof salesChannelEnum.enumValues)[number];

  @ApiPropertyOptional({ description: '송장 전·후', enum: DELIVERY_MESSAGE_STAGES, default: 'all' })
  @IsOptional()
  @IsIn(DELIVERY_MESSAGE_STAGES)
  stage: DeliveryMessageStage = 'all';

  @ApiPropertyOptional({ description: '강조 문구가 있는 것만', default: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  highlightedOnly: boolean = true;

  @ApiPropertyOptional({ enum: DELIVERY_MESSAGE_KEYWORD_TYPES, default: 'all' })
  @IsOptional()
  @IsIn(DELIVERY_MESSAGE_KEYWORD_TYPES)
  keywordType: DeliveryMessageKeywordType = 'all';

  @ApiPropertyOptional({ description: '검색어' })
  @IsOptional()
  @IsString()
  keyword?: string;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}
