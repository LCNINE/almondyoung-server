import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CUSTOMER_PURCHASE_SORT_KEYS, type CustomerPurchaseSortKey } from '../customer-purchase-list.manager';

const toBoolean = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

/** 목록과 내보내기가 같이 쓰는 필터. 금액은 원, 경과일은 오늘(KST)에서 마지막 구매일까지의 날 수. */
export class CustomerPurchaseFilterQueryDto {
  @ApiPropertyOptional({ enum: CUSTOMER_PURCHASE_SORT_KEYS, default: 'netAmount' })
  @IsOptional()
  @IsIn(CUSTOMER_PURCHASE_SORT_KEYS)
  sort?: CustomerPurchaseSortKey = 'netAmount';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({ description: '아이디 부분일치. 이름 원문을 볼 수 있는 사람은 이름도 찾는다' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  q?: string;

  @ApiPropertyOptional({ description: '순구매액 하한(원, 포함)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  minNet?: number;

  @ApiPropertyOptional({ description: '순구매액 상한(원, 포함)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  maxNet?: number;

  @ApiPropertyOptional({ description: '주문 건수 하한(포함)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minOrders?: number;

  @ApiPropertyOptional({ description: 'true 면 재구매 고객만, false 면 한 번만 산 고객만' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  repeat?: boolean;

  @ApiPropertyOptional({ description: '마지막 구매 후 경과일 하한(포함)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minDaysSince?: number;

  @ApiPropertyOptional({ description: '마지막 구매 후 경과일 상한(포함)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxDaysSince?: number;

  @ApiPropertyOptional({ description: 'true 면 마케팅 수신에 동의한 고객만' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  marketingOnly?: boolean;
}

export class CustomerPurchaseListQueryDto extends CustomerPurchaseFilterQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 50;
}
