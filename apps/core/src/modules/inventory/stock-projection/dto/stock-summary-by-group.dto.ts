import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { PaginationQueryDto } from '../../shared/dto';
import { stockTypeEnum } from '../../schema/inventory.schema';

type StockType = (typeof stockTypeEnum.enumValues)[number];

// 기본 창고 UUID도 허용한다 — IsUUID는 version/variant 니블이 없는 기존 ID를 거부한다.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STOCK_QUEUES = [
  'unshipped',
  'shortage',
  'below_safety_stock',
  'out_of_stock',
  'in_stock',
  'has_safety_stock',
  'negative',
  'no_unshipped',
] as const;
export type StockQueue = (typeof STOCK_QUEUES)[number];
const STOCK_SEARCH_BY = ['all', 'name', 'barcode', 'location', 'supplier'] as const;
export type StockSearchBy = (typeof STOCK_SEARCH_BY)[number];
const SALE_STATUSES = ['on_sale', 'not_on_sale'] as const;
export type StockSaleStatus = (typeof SALE_STATUSES)[number];
const SOLD_OUT_STATES = ['none', 'partial', 'all'] as const;
export type StockSoldOut = (typeof SOLD_OUT_STATES)[number];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STOCK_SORTS = [
  'name_asc',
  'name_desc',
  'registered_asc',
  'registered_desc',
  'supplier_asc',
  'code_asc',
  'code_desc',
  'option_stock_asc',
  'option_stock_desc',
  'product_stock_asc',
  'product_stock_desc',
  'unshipped_asc',
  'unshipped_desc',
] as const;
export type StockSort = (typeof STOCK_SORTS)[number];
const STOCK_OPTION_SORTS = [
  'name_asc',
  'name_desc',
  'registered_asc',
  'registered_desc',
  'stock_asc',
  'stock_desc',
  'barcode_asc',
  'barcode_desc',
] as const;
export type StockOptionSort = (typeof STOCK_OPTION_SORTS)[number];

export class GetStockSummaryByGroupQueryDto extends PaginationQueryDto {
  @ApiProperty({ description: '창고 ID', required: false })
  @IsOptional()
  @Matches(UUID_PATTERN)
  warehouseId?: string;

  @ApiProperty({ description: '공급사 ID (sku_suppliers)', required: false })
  @IsOptional()
  @Matches(UUID_PATTERN)
  supplierId?: string;

  @ApiProperty({ description: 'SKU 이름·코드·활성 상품명 부분 검색', required: false })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({
    description: 'search 의 기준 — barcode 는 바코드·SKU 코드 완전일치, 나머지는 부분일치',
    required: false,
    enum: STOCK_SEARCH_BY,
    default: 'all',
  })
  @IsOptional()
  @IsIn(STOCK_SEARCH_BY)
  searchBy?: StockSearchBy;

  @ApiProperty({ description: '두 번째 키워드 — search 와 AND', required: false })
  @IsOptional()
  @IsString()
  search2?: string;

  @ApiProperty({ description: 'search2 의 기준', required: false, enum: STOCK_SEARCH_BY, default: 'all' })
  @IsOptional()
  @IsIn(STOCK_SEARCH_BY)
  searchBy2?: StockSearchBy;

  @ApiProperty({ description: '옵션(SKU) 이름 부분 검색 — 그룹이 아니라 옵션 행을 좁힌다', required: false })
  @IsOptional()
  @IsString()
  optionSearch?: string;

  @ApiProperty({ description: '두 번째 옵션 키워드 — optionSearch 와 AND', required: false })
  @IsOptional()
  @IsString()
  optionSearch2?: string;

  @ApiProperty({
    description: '쉼표로 여럿 — 한 옵션(창고별 행)이 모두 해당하는 상품 그룹',
    required: false,
    enum: STOCK_QUEUES,
    isArray: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.split(',') : value))
  @IsIn(STOCK_QUEUES, { each: true })
  queue?: StockQueue[];

  @ApiProperty({
    description: 'on_sale = 옵션 중 하나라도 활성 쇼핑몰 상품에 매칭된 상품 그룹',
    required: false,
    enum: SALE_STATUSES,
  })
  @IsOptional()
  @IsIn(SALE_STATUSES)
  saleStatus?: StockSaleStatus;

  @ApiProperty({
    description: '가용(정상 재고 − 미발송) 0 이하인 옵션이 none 없음 / partial 일부 / all 전부',
    required: false,
    enum: SOLD_OUT_STATES,
  })
  @IsOptional()
  @IsIn(SOLD_OUT_STATES)
  soldOut?: StockSoldOut;

  @ApiProperty({ description: '상품등록일(가장 이른 옵션 생성일, KST) 시작 YYYY-MM-DD', required: false })
  @IsOptional()
  @Matches(DATE_PATTERN)
  registeredFrom?: string;

  @ApiProperty({ description: '상품등록일 끝 YYYY-MM-DD — 그날 하루 전체 포함', required: false })
  @IsOptional()
  @Matches(DATE_PATTERN)
  registeredTo?: string;

  @ApiProperty({
    description: '입고예정일(직접 넣은 날짜와 그 창고로 오는 발주·선적) 시작 YYYY-MM-DD — 옵션 하나라도 걸리면 그 상품',
    required: false,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  restockFrom?: string;

  @ApiProperty({ description: '입고예정일 끝 YYYY-MM-DD', required: false })
  @IsOptional()
  @Matches(DATE_PATTERN)
  restockTo?: string;

  @ApiProperty({
    description:
      '상품(그룹) 순서 — option_stock 은 옵션 중 최대 정상 재고, product_stock 은 정상 재고 합계, unshipped 는 미발송 합계. 없으면 부족·미발송 많은 순',
    required: false,
    enum: STOCK_SORTS,
  })
  @IsOptional()
  @IsIn(STOCK_SORTS)
  sort?: StockSort;

  @ApiProperty({ description: '상품 안 옵션 행 순서 — 없으면 옵션 이름순', required: false, enum: STOCK_OPTION_SORTS })
  @IsOptional()
  @IsIn(STOCK_OPTION_SORTS)
  optionSort?: StockOptionSort;
}

export class StockSummaryGroupSkuDto {
  @ApiProperty()
  skuId: string;

  @ApiProperty()
  skuName: string;

  @ApiProperty()
  skuCode: string;

  @ApiProperty()
  warehouseId: string;

  @ApiProperty()
  warehouseName: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '이 창고에 ON_HAND 재고가 있는 선반(standard) 코드 중 첫 번째, 없으면 가져온 상품위치',
  })
  shelfPosition: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      '정해진 선반 코드 — 이 창고의 사용 중인 평소 선반, 없으면 가져온 상품위치. 재고가 있는 선반과 다를 수 있다',
  })
  usualShelfCode: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      '정해진 선반 로케이션 ID — 이 창고의 등록된 쓰는 선반일 때만. null 이면 usualShelfCode 는 가져온 글자다',
  })
  usualShelfId: string | null;

  @ApiProperty({ description: '정해진 선반이 없어, 입고하며 고른 선반을 서버가 기억할 수 있다' })
  canRememberUsual: boolean;

  @ApiProperty({ type: [String], description: '연결된 판매 옵션(variant) ID — 없으면 빈 배열' })
  variantIds: string[];

  @ApiProperty({ enum: stockTypeEnum.enumValues })
  stockType: StockType;

  @ApiProperty({ type: [String], description: '대표 바코드 먼저, 그다음 등록 시각 오름차순(같으면 바코드 오름차순)' })
  barcodes: string[];

  @ApiProperty({ description: 'onHand + defective + inTransfer + returned' })
  currentQuantity: number;

  @ApiProperty({ description: '정상 재고(ON_HAND) — 부족·가용 계산의 기준' })
  onHandQuantity: number;

  @ApiProperty({ description: '가용 = 정상 재고 − 미발송 (셀메이트와 같은 식, 음수 가능)' })
  availableQuantity: number;

  @ApiProperty({ description: 'FOI 주문 수량 − 출고 수량 − 취소 수량의 양수 합계' })
  unshippedQuantity: number;

  @ApiProperty({ description: 'max(미출고 − 정상 재고(ON_HAND), 0)' })
  shortageQuantity: number;

  @ApiProperty({ type: Number, nullable: true, description: '보충 SKU override의 안전재고' })
  safetyStock: number | null;

  @ApiProperty()
  belowSafetyStock: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '판매단가 — 이 SKU 하나만 1개로 연결된 활성 상품 중 먼저 만든 상품의 기본 판매가',
  })
  unitPrice: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '원가 — 매칭된 활성 상품 공급가 중 최댓값. 원가 조회 권한이 없거나 등록되지 않았으면 null',
  })
  unitCost: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      '입고예정일 YYYY-MM-DD — 직접 넣은 날짜 우선, 없으면 이 창고로 오는 발주·선적 중 오늘 이후 가장 이른 날',
  })
  incomingDate: string | null;

  @ApiProperty({ description: '입고예정일이 대략적인 날짜인지 — 선적과 해외 발주는 true' })
  incomingApproximate: boolean;

  @ApiProperty({ description: '이 창고로 오는 발주·선적의 남은 수량 합계 — 예정일이 지났거나 없는 것도 포함' })
  incomingQuantity: number;
}

export class StockSummaryGroupDto {
  @ApiProperty({ type: String, nullable: true })
  groupId: string | null;

  @ApiProperty()
  groupName: string;

  @ApiProperty({ type: String, nullable: true })
  groupCode: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '쇼핑몰 상품(PIM) 대표 이미지 file-service fileId — 그룹 옵션 중 매칭된 활성 상품의 대표 이미지',
  })
  imageFileId: string | null;

  @ApiProperty({ type: String, nullable: true, description: '대표 이미지를 낸 쇼핑몰 상품(PIM) masterId' })
  masterId: string | null;

  @ApiProperty({ description: '옵션 중 가장 이른 SKU 생성 시각 (ISO 8601)' })
  registeredAt: string;

  @ApiProperty({ type: String, nullable: true, description: '옵션에 연결된 공급처 중 이름순 첫 번째' })
  supplierName: string | null;

  @ApiProperty({ type: [StockSummaryGroupSkuDto] })
  skus: StockSummaryGroupSkuDto[];
}

export class StockSummaryCountsDto {
  @ApiProperty({ description: '미발송이 있는 상품(그룹) 수' })
  unshippedProducts: number;

  @ApiProperty({ description: '부족 수량 합계' })
  shortageQuantity: number;

  @ApiProperty({ description: '부족한 옵션 수' })
  shortageOptions: number;

  @ApiProperty({ description: '안정재고 미만 옵션 수' })
  belowSafetyOptions: number;

  @ApiProperty({ description: '가용재고(정상 재고 − 미발송)가 0 이하인 옵션 수' })
  emptyOptions: number;

  @ApiProperty({ description: '목록 조건(큐·옵션 검색 포함)에 걸린 행의 정상 재고 합계' })
  totalQuantity: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      '목록 조건에 걸린 행의 정상 재고 × 원가(매칭된 활성 상품 공급가 중 최댓값, 없으면 0) 합계. 원가 조회 권한이 없으면 null',
  })
  totalCostAmount: number | null;
}

export class StockSummaryByGroupResponseDto {
  @ApiProperty({ type: [StockSummaryGroupDto] })
  data: StockSummaryGroupDto[];

  @ApiProperty({ description: '그룹 수' })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;

  @ApiProperty({
    type: StockSummaryCountsDto,
    description: '옵션 수·부족 카드는 큐와 상관없고, 합계 수량·금액은 큐까지 목록 조건 그대로',
  })
  summary: StockSummaryCountsDto;
}

export class StockSummarySupplierDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;
}

export class StockSummarySuppliersResponseDto {
  @ApiProperty({ type: [StockSummarySupplierDto], description: 'SKU 에 연결된 공급처만, 이름순' })
  data: StockSummarySupplierDto[];
}
