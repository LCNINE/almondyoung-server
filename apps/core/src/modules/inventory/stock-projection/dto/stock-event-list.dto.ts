import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { IsCalendarDateConstraint, isCalendarDate } from '@app/shared';
import { transitionTypeValues, type TransitionTypeEnum } from '../../schema/enum-values';
import { daysBetween, STOCK_EVENT_LIST_TYPES, type StockEventListType } from '../services/stock-event-list';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RANGE_DAYS = 92;

@ValidatorConstraint({ name: 'stockEventListRange', async: false })
class StockEventListRangeConstraint implements ValidatorConstraintInterface {
  validate(to: unknown, args: ValidationArguments): boolean {
    const from: unknown = Reflect.get(args.object, 'from');

    if (typeof from !== 'string' || typeof to !== 'string' || !isCalendarDate(from) || !isCalendarDate(to)) {
      return true;
    }

    const days = daysBetween(from, to);

    return days >= 0 && days < MAX_RANGE_DAYS;
  }

  defaultMessage(args: ValidationArguments): string {
    const from: unknown = Reflect.get(args.object, 'from');

    if (typeof from === 'string' && typeof args.value === 'string' && daysBetween(from, args.value) < 0) {
      return '시작일이 종료일보다 늦어요';
    }

    return `기간은 ${MAX_RANGE_DAYS}일까지 볼 수 있어요`;
  }
}

export class StockEventListQueryDto {
  @ApiProperty({ description: '창고 ID' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @Matches(UUID_PATTERN)
  warehouseId: string;

  @ApiProperty({ description: '시작일 YYYY-MM-DD (KST 하루 경계)' })
  @Validate(IsCalendarDateConstraint)
  from: string;

  @ApiProperty({ description: '끝일 YYYY-MM-DD — 그날 하루 전체 포함, 시작일을 넣어 92일까지' })
  @Validate(IsCalendarDateConstraint)
  @Validate(StockEventListRangeConstraint)
  to: string;

  @ApiProperty({ enum: STOCK_EVENT_LIST_TYPES, required: false })
  @IsOptional()
  @IsIn(STOCK_EVENT_LIST_TYPES)
  type?: StockEventListType;

  @ApiProperty({ description: '상품명·옵션명 부분일치', required: false })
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

export class StockEventListRowDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: 'ISO 시각' })
  occurredAt: string;

  @ApiProperty({ enum: STOCK_EVENT_LIST_TYPES })
  type: StockEventListType;

  @ApiProperty({ enum: transitionTypeValues })
  transitionType: TransitionTypeEnum;

  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty({ type: String, nullable: true })
  groupName: string | null;

  @ApiProperty({ type: String, nullable: true })
  locationCode: string | null;

  @ApiProperty({ type: String, nullable: true, description: '화면에 보일 자리 이름. 입고 기본 자리는 입고존' })
  locationName: string | null;

  @ApiProperty({ description: '그 창고로 들어오면 +, 나가면 −, 창고 안 이동은 +' })
  quantity: number;

  @ApiProperty({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ type: String, nullable: true })
  actorId: string | null;

  @ApiProperty({ description: '취소된 기록' })
  cancelled: boolean;

  @ApiProperty({ description: '취소로 생긴 반대 기록' })
  isReversal: boolean;

  @ApiProperty({ type: String, nullable: true, description: '이 기록을 만든 입고 회차. 입고 화면에서만 취소한다' })
  receiptId: string | null;

  @ApiProperty({ type: String, nullable: true, description: '이 기록을 만든 입고 회차의 줄' })
  lineId: string | null;

  @ApiProperty({ type: String, nullable: true, description: '입고할 때 적은 작업메모' })
  memo: string | null;
}

export class StockEventListResponseDto {
  @ApiProperty({ type: [StockEventListRowDto] })
  data: StockEventListRowDto[];

  @ApiProperty()
  total: number;
}
