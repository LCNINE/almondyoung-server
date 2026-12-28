import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsEnum,
  IsDateString,
  IsInt,
  Min,
  IsIn,
  IsString,
  IsBoolean,
  IsArray,
  IsUUID,
  ValidateIf,
  ArrayMaxSize,
  Matches,
  IsISO8601,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { orderStatusEnum, salesChannelEnum } from '../schema/sales-order.schema';
import {
  PREPARATION_KINDS,
  PREPARATION_ROWS,
  type PreparationKind,
  type PreparationRow,
} from '../../fulfillment/outbound-preparation/preparation-filter';
import { PREPARATION_HOLDER_PATTERN } from '../../fulfillment/dto/outbound-preparation.dto';

const orderStatusValues = orderStatusEnum.enumValues;
type OrderStatusEnum = (typeof orderStatusValues)[number];

const salesChannelValues = salesChannelEnum.enumValues;
type SalesChannelEnum = (typeof salesChannelValues)[number];

// 구분 필터 — 재고/매칭 상태 파생 (어드민 주문내역 화면 '구분')
export const ORDER_TYPE_GROUPS = [
  'all', // 전체
  'pending', // 주문 미확정
  'unmatched', // 매칭안됨 (매칭이 없어 FO 생성을 기다리는 주문)
  'direct', // 직배송 (입점사 상자 존재)
] as const;
export type OrderTypeGroup = (typeof ORDER_TYPE_GROUPS)[number];

export const ORDER_KEYWORD_TYPES = ['all', 'orderNo', 'receiver', 'phone', 'product', 'trackingNo'] as const;
export type OrderKeywordType = (typeof ORDER_KEYWORD_TYPES)[number];
export const ORDER_SECONDARY_KEYWORD_TYPES = ['orderNo', 'product', 'trackingNo'] as const;
export type OrderSecondaryKeywordType = (typeof ORDER_SECONDARY_KEYWORD_TYPES)[number];

export const ORDER_LIST_SORTS = ['newest', 'oldest'] as const;
export type OrderListSort = (typeof ORDER_LIST_SORTS)[number];

const toBool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1';

// 쉼표 목록 또는 반복 파라미터·JSON 배열을 배열로
const toList = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string' && !Array.isArray(value)) {
    return value;
  }

  const values: unknown[] = Array.isArray(value) ? value : [value];

  return values.flatMap((item) =>
    typeof item === 'string'
      ? item
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : [item],
  );
};

const hasPreparation = (dto: SalesOrderFilterDto) =>
  dto.preparationWarehouseId !== undefined || dto.preparationRow !== undefined;

export const NO_MANUAL_VENDOR = 'none';

export class SalesOrderFilterDto {
  @ApiPropertyOptional({ description: '조회 시작일 (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: '조회 종료일 (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: '판매 채널', enum: salesChannelValues })
  @IsOptional()
  @IsEnum(salesChannelValues)
  channel?: SalesChannelEnum;

  @ApiPropertyOptional({
    description: '판매 채널 목록 (쉼표 구분 또는 반복 파라미터)',
    enum: salesChannelValues,
    isArray: true,
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string' && !Array.isArray(value)) {
      return value;
    }

    const values: unknown[] = Array.isArray(value) ? value : [value];

    return values.flatMap((channel) =>
      typeof channel === 'string'
        ? channel
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [channel],
    );
  })
  @IsOptional()
  @IsArray()
  @IsEnum(salesChannelValues, { each: true })
  channels?: SalesChannelEnum[];

  @ApiPropertyOptional({ description: "수기 주문 판매처. 'none' 은 판매처가 없는 주문" })
  @IsOptional()
  @ValidateIf((dto: SalesOrderFilterDto) => dto.manualVendorId !== NO_MANUAL_VENDOR)
  @IsUUID()
  manualVendorId?: string;

  @ApiPropertyOptional({ description: '수기 주문 입력 차수' })
  @IsOptional()
  @IsUUID()
  manualInputBatchId?: string;

  // 송장 출력 표 한 줄의 상자에 든 주문만. 창고와 줄은 같이 온다. 아래 넷은 송장 출력 화면의 검색 조건 그대로다
  @ApiPropertyOptional({ description: '송장 출력: 창고' })
  @ValidateIf(hasPreparation)
  @IsUUID()
  preparationWarehouseId?: string;

  @ApiPropertyOptional({
    description: '송장 출력: 분류 또는 all(완전출고·부분출고·출고불가 전체)',
    enum: PREPARATION_ROWS,
  })
  @ValidateIf(hasPreparation)
  @IsIn(PREPARATION_ROWS)
  preparationRow?: PreparationRow;

  @ApiPropertyOptional({ description: '송장 출력: 주문일 시작 (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  preparationOrderedFrom?: string;

  @ApiPropertyOptional({ description: '송장 출력: 주문일 끝 (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  preparationOrderedTo?: string;

  @ApiPropertyOptional({ description: '송장 출력: 판매처(쉼표 목록)', enum: salesChannelValues, isArray: true })
  @Transform(toList)
  @IsOptional()
  @IsArray()
  @IsEnum(salesChannelValues, { each: true })
  preparationChannels?: SalesChannelEnum[];

  @ApiPropertyOptional({ description: '송장 출력: 화주(쉼표 목록, own 또는 위탁 화주 id)', isArray: true })
  @Transform(toList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(PREPARATION_HOLDER_PATTERN, { each: true })
  preparationHolders?: string[];

  @ApiPropertyOptional({ description: '송장 출력: 탭(general 일반건, apart 별도인쇄건)', enum: PREPARATION_KINDS })
  @IsOptional()
  @IsIn(PREPARATION_KINDS)
  preparationKind?: PreparationKind;

  @ApiPropertyOptional({ description: '송장 출력: 그 줄에서 고른 상자(쉼표 목록). 없으면 줄 전체', isArray: true })
  @Transform(toList)
  @IsOptional()
  @IsArray()
  // ponytail: 주소에 실려 오므로 200개까지. 더 고르면 화면이 줄 전체로 연다
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  preparationShipmentIds?: string[];

  @ApiPropertyOptional({
    description: '이 결제(wallet intent)들의 주문만(쉼표 목록) — 송금 대기 환불의 주문을 찾는다',
    isArray: true,
  })
  @Transform(toList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  walletIntentIds?: string[];

  @ApiPropertyOptional({ description: '주문 상태(단일)', enum: orderStatusValues })
  @IsOptional()
  @IsEnum(orderStatusValues)
  status?: OrderStatusEnum;

  @ApiPropertyOptional({ description: '구분 (재고/매칭 상태)', enum: ORDER_TYPE_GROUPS })
  @IsOptional()
  @IsIn(ORDER_TYPE_GROUPS)
  typeGroup?: OrderTypeGroup;

  @ApiPropertyOptional({ description: "취소/타임아웃 제외 (typeGroup='all'일 때)" })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  excludeTerminal?: boolean;

  @ApiPropertyOptional({ description: "직배 주문 중 아직 발송 전(송장 미입력)인 것만 (typeGroup='direct'일 때)" })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  directAwaitingInvoice?: boolean;

  @ApiPropertyOptional({ description: 'CS: 아직 보낼 상품이 남은 주문만' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  unshippedOnly?: boolean;

  @ApiPropertyOptional({ description: 'CS: 살아 있는 상자 또는 인쇄 건에 송장이 없는 주문만' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  missingWaybillOnly?: boolean;

  @ApiPropertyOptional({ description: 'CS: 통합·주문번호 검색에서 정확한 주문번호를 먼저 표시' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  csExactOrderNoFirst?: boolean;

  @ApiPropertyOptional({ description: '환불 실패/수동처리 주문만' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  refundIssueOnly?: boolean;

  @ApiPropertyOptional({ description: '키워드' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  keyword?: string;

  @ApiPropertyOptional({ description: '키워드 검색 대상', enum: ORDER_KEYWORD_TYPES })
  @IsOptional()
  @IsIn(ORDER_KEYWORD_TYPES)
  keywordType?: OrderKeywordType;

  @ApiPropertyOptional({ description: 'CS 보조 검색어. 타입과 함께 제공' })
  @ValidateIf(
    (dto: SalesOrderFilterDto) => dto.secondaryKeyword !== undefined || dto.secondaryKeywordType !== undefined,
  )
  @IsString()
  @Matches(/\S/)
  @MaxLength(128)
  secondaryKeyword?: string;

  @ApiPropertyOptional({ description: 'CS 보조 검색 대상', enum: ORDER_SECONDARY_KEYWORD_TYPES })
  @ValidateIf(
    (dto: SalesOrderFilterDto) => dto.secondaryKeyword !== undefined || dto.secondaryKeywordType !== undefined,
  )
  @IsIn(ORDER_SECONDARY_KEYWORD_TYPES)
  secondaryKeywordType?: OrderSecondaryKeywordType;

  @ApiPropertyOptional({ description: '정렬 (기본 newest)', enum: ORDER_LIST_SORTS })
  @IsOptional()
  @IsIn(ORDER_LIST_SORTS)
  sort?: OrderListSort;

  @ApiPropertyOptional({
    description:
      '함께 실을 값(쉼표 목록). detail: 취소 요청·환불 링크·현장 취소 대기 수량, work: 상자 정보(limit 100 이하)',
    example: 'detail,work',
  })
  @IsOptional()
  @IsString()
  include?: string;

  @ApiPropertyOptional({ description: '조회할 최대 개수', default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  limit?: number = 20;

  @ApiPropertyOptional({ description: '건너뛸 개수', default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Transform(({ value }) => parseInt(value, 10))
  offset?: number = 0;
}
