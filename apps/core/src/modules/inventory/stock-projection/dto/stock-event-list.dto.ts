import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { inboundReceiptSourceEnum } from '../../schema/inventory.schema';
import { transitionTypeValues, type TransitionTypeEnum } from '../../schema/enum-values';
import {
  STOCK_EVENT_DIRECTIONS,
  STOCK_EVENT_LIST_TYPES,
  STOCK_EVENT_NOTE_STATUSES,
  STOCK_EVENT_SEARCH_BY,
  type StockEventDirection,
  type StockEventListType,
  type StockEventNoteStatus,
  type StockEventSearchBy,
  type StockEventSource,
} from '../services/stock-event-list';
import { PeriodDate } from './date-period.validator';
import { UUID_PATTERN } from './stock-summary-by-group.dto';

const hasNoOtherScope = (query: object): boolean =>
  ['eventId', 'recordedFrom', 'recordedTo'].every((key) => !Reflect.get(query, key));

export class StockEventListQueryDto {
  @ApiProperty({ description: '창고 ID. 없으면 모든 창고', required: false })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @Matches(UUID_PATTERN)
  warehouseId?: string;

  @ApiProperty({
    description: '입출고일 시작 YYYY-MM-DD (KST 하루 경계). 기록 하나를 고르지 않으면 입출고일이나 입력일시가 필요',
    required: false,
  })
  @PeriodDate('from', 'to', hasNoOtherScope)
  from?: string;

  @ApiProperty({
    description: '입출고일 끝 YYYY-MM-DD — 그날 하루 전체 포함, 시작일을 넣어 92일까지',
    required: false,
  })
  @PeriodDate('from', 'to')
  to?: string;

  @ApiProperty({ description: '입력일시 시작 YYYY-MM-DD (KST 하루 경계)', required: false })
  @PeriodDate('recordedFrom', 'recordedTo')
  recordedFrom?: string;

  @ApiProperty({ description: '입력일시 끝 YYYY-MM-DD — 그날 하루 전체 포함, 92일까지', required: false })
  @PeriodDate('recordedFrom', 'recordedTo')
  recordedTo?: string;

  @ApiProperty({ enum: STOCK_EVENT_LIST_TYPES, required: false })
  @IsOptional()
  @IsIn(STOCK_EVENT_LIST_TYPES)
  type?: StockEventListType;

  @ApiProperty({ description: 'search 로 찾을 칸', enum: STOCK_EVENT_SEARCH_BY, required: false, default: 'all' })
  @IsIn(STOCK_EVENT_SEARCH_BY)
  searchBy: StockEventSearchBy = 'all';

  @ApiProperty({ description: '공급처·상품명·옵션명·바코드 부분일치', required: false })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({ description: '목록에 보이는 공급처', required: false })
  @IsOptional()
  @Matches(UUID_PATTERN)
  supplierId?: string;

  @ApiProperty({ description: '작업자', required: false })
  @IsOptional()
  @Matches(UUID_PATTERN)
  actorId?: string;

  @ApiProperty({ description: '작업메모 처리여부', enum: STOCK_EVENT_NOTE_STATUSES, required: false })
  @IsOptional()
  @IsIn(STOCK_EVENT_NOTE_STATUSES)
  noteStatus?: StockEventNoteStatus;

  @ApiProperty({ description: '기록 하나만 볼 때. 기간이 없어도 된다', required: false })
  @IsOptional()
  @Matches(UUID_PATTERN)
  eventId?: string;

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

export class CancelStockEventDto {
  @ApiProperty({ required: false, description: '취소 사유', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    required: false,
    nullable: true,
    description: '화면에서 본 기록의 마지막 수정 내역. 보내면 그 뒤에 누가 고쳤을 때 409',
  })
  @IsOptional()
  @Matches(UUID_PATTERN)
  lastEditId?: string | null;
}

export class StockEventListRowDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: 'ISO 시각' })
  occurredAt: string;

  @ApiProperty({ description: '입력일시, ISO 시각' })
  recordedAt: string;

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

  @ApiProperty({ type: String, nullable: true, description: '대표 바코드' })
  barcode: string | null;

  @ApiProperty({ type: String, nullable: true })
  supplierId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '기록의 공급처, 없으면 발주 공급처, 그것도 없으면 상품의 하나뿐인 공급처',
  })
  supplierName: string | null;

  @ApiProperty({ description: '창고를 옮긴 입고는 옮긴 창고' })
  warehouseId: string;

  @ApiProperty()
  warehouseName: string;

  @ApiProperty({ type: String, nullable: true })
  locationCode: string | null;

  @ApiProperty({ type: String, nullable: true, description: '화면에 보일 자리 이름. 입고 기본 자리는 입고존' })
  locationName: string | null;

  @ApiProperty({
    enum: STOCK_EVENT_DIRECTIONS,
    description: '고른 창고로 들어왔는지 나갔는지. move 는 창고 안 이동이고, 모든 창고를 볼 때는 창고 사이 이동도 move',
  })
  direction: StockEventDirection;

  @ApiProperty({ description: '취소하고 남은 수량. 그 창고로 들어오면 +, 나가면 −, 창고 안 이동은 +' })
  quantity: number;

  @ApiProperty({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ type: String, nullable: true })
  actorId: string | null;

  @ApiProperty({
    type: Number,
    required: false,
    nullable: true,
    description: '원가. 원가 조회 권한이 없으면 키가 없다',
  })
  unitCost?: number | null;

  @ApiProperty({
    type: Number,
    required: false,
    nullable: true,
    description: '원가 × 수량, 부호는 수량과 같다. 이동이거나 원가를 모르면 null. 원가 조회 권한이 없으면 키가 없다',
  })
  amount?: number | null;

  @ApiProperty({ description: '취소된 기록은 목록에 없어 항상 false. 옛 화면이 읽는다' })
  cancelled: boolean;

  @ApiProperty({ description: '취소로 생긴 기록은 목록에 없어 항상 false. 옛 화면이 읽는다' })
  isReversal: boolean;

  @ApiProperty({ type: String, nullable: true, description: '이 기록을 만든 입고 회차. 입고 화면에서만 취소한다' })
  receiptId: string | null;

  @ApiProperty({ type: String, nullable: true, description: '이 기록을 만든 입고 회차의 줄' })
  lineId: string | null;

  @ApiProperty({
    enum: inboundReceiptSourceEnum.enumValues,
    nullable: true,
    description: '입고 구분. 입고가 아니면 null',
  })
  source: StockEventSource | null;

  @ApiProperty({ type: String, nullable: true, description: '지금 작업메모' })
  memo: string | null;

  @ApiProperty({ enum: STOCK_EVENT_NOTE_STATUSES, description: 'done 은 지금 메모가 비었고 완료한 메모가 있는 것' })
  noteStatus: StockEventNoteStatus;

  @ApiProperty({ description: '지금 메모나 완료한 메모가 있다' })
  hasNote: boolean;

  @ApiProperty({ description: '수량·창고·공급처·원가를 고칠 수 있는 기록' })
  editable: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '마지막 수정 내역. 고친 적이 없으면 null. 고치거나 취소할 때 그대로 돌려보낸다',
  })
  lastEditId: string | null;
}

export class StockEventListTotalsDto {
  @ApiProperty({ description: '들어온 수량 합 (0 이상)' })
  inQty: number;

  @ApiProperty({ description: '나간 수량 합 (부호 없이 0 이상)' })
  outQty: number;

  @ApiProperty({ description: '창고 안 이동 수량 합. 모든 창고를 볼 때는 창고 사이 이동도 여기에 든다' })
  moveQty: number;

  @ApiProperty({ required: false, description: '들어온 금액 합. 원가를 모르는 기록은 빠진다. 권한이 없으면 키가 없다' })
  inAmount?: number;

  @ApiProperty({ required: false, description: '나간 금액 합(부호 없음). 권한이 없으면 키가 없다' })
  outAmount?: number;
}

export class StockEventListResponseDto {
  @ApiProperty({ type: [StockEventListRowDto] })
  data: StockEventListRowDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ type: StockEventListTotalsDto, description: '페이지가 아니라 조건 전체의 합계' })
  totals: StockEventListTotalsDto;
}
