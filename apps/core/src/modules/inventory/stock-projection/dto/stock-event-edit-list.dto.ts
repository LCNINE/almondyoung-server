import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { STOCK_EVENT_LIST_TYPES, type StockEventListType } from '../services/stock-event-list';
import { PeriodDate } from './date-period.validator';

const STOCK_EVENT_EDIT_KINDS = ['edit', 'delete'] as const;
export type StockEventEditKind = (typeof STOCK_EVENT_EDIT_KINDS)[number];

export class StockEventEditListQueryDto {
  @ApiProperty({ enum: STOCK_EVENT_EDIT_KINDS, description: 'edit 는 수정된 목록, delete 는 삭제된 목록' })
  @IsIn(STOCK_EVENT_EDIT_KINDS)
  kind: StockEventEditKind;

  @ApiProperty({ description: '고친 날 시작 YYYY-MM-DD (KST 하루 경계). 없으면 전체 기간', required: false })
  @PeriodDate('from', 'to')
  from?: string;

  @ApiProperty({ description: '고친 날 끝 YYYY-MM-DD — 그날 하루 전체 포함, 92일까지', required: false })
  @PeriodDate('from', 'to')
  to?: string;

  @ApiProperty({ description: '상품명·옵션명·공급처 부분일치', required: false })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({ required: false, default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiProperty({ required: false, default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class StockEventEditSideDto {
  @ApiProperty({ type: String, nullable: true })
  warehouseId: string | null;

  @ApiProperty({ type: String, nullable: true })
  warehouseName: string | null;

  @ApiProperty({ type: String, nullable: true })
  supplierId: string | null;

  @ApiProperty({ type: String, nullable: true })
  supplierName: string | null;

  @ApiProperty({ description: '기록의 남은 수량 (부호 없음)' })
  quantity: number;

  @ApiProperty({ type: Number, nullable: true, description: '고치기 전 창고의 재고. 모르면 null' })
  stockQty: number | null;

  @ApiProperty({
    type: Number,
    required: false,
    nullable: true,
    description: '원가. 원가 조회 권한이 없으면 키가 없다',
  })
  unitCost?: number | null;
}

export class StockEventEditRowDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: '고친 기록' })
  eventId: string;

  @ApiProperty({ description: '한 일. 예: 입고 취소' })
  work: string;

  @ApiProperty({ type: String, nullable: true, description: '고친 사람. 모르면 null' })
  actorId: string | null;

  @ApiProperty({ description: '고친 시각, ISO' })
  createdAt: string;

  @ApiProperty({ description: '기록의 입출고 시각, ISO' })
  occurredAt: string;

  @ApiProperty({ enum: STOCK_EVENT_LIST_TYPES, nullable: true, description: '반품 처리처럼 구분에 없는 기록은 null' })
  type: StockEventListType | null;

  @ApiProperty({ type: String, nullable: true })
  groupName: string | null;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ type: StockEventEditSideDto })
  before: StockEventEditSideDto;

  @ApiProperty({ type: StockEventEditSideDto })
  after: StockEventEditSideDto;
}

export class StockEventEditListResponseDto {
  @ApiProperty({ type: [StockEventEditRowDto] })
  data: StockEventEditRowDto[];

  @ApiProperty()
  total: number;
}
