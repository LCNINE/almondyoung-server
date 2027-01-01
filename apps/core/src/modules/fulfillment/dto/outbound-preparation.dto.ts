import { StockGivenDto } from './stock-given.dto';
import type { CombinedAllocationTier } from '../allocation-tier/combined-tier';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { PREPARATION_BUCKETS, PreparationBucket } from '../outbound-preparation/outbound-preparation-classify';
import { ShipmentSplitShareDto } from './consolidation.dto';
import { StockHoldViewDto } from './stock-hold-view.dto';
import { salesChannelEnum } from '../../inventory/schema/inventory.schema';
import { PREPARATION_KINDS, PreparationKind } from '../outbound-preparation/preparation-filter';
import type { PreparationKeywordSearch } from '../outbound-preparation/preparation-keyword';
import type { ApartReason } from '../outbound-preparation/apart-shipments';

type SalesChannel = (typeof salesChannelEnum.enumValues)[number];

// 화주 필터 값: own(자사) 또는 위탁 화주 id
export const PREPARATION_HOLDER_PATTERN = /^(own|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export class OutboundPreparationQueryDto {
  @IsUUID()
  warehouseId: string;

  @IsOptional()
  @IsIn(PREPARATION_BUCKETS)
  bucket?: PreparationBucket;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  // 화주로 거른다. 쉼표로 여럿: own(자사) 또는 위탁 화주 id. 비우면 전부
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter((part) => part.length > 0) : value,
  )
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(PREPARATION_HOLDER_PATTERN, { each: true })
  holders?: string[];

  // 주문일(한국 날짜) 범위, 양끝 포함. 완전출고·부분출고·출고불가 상자에만 걸린다
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  orderedFrom?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  orderedTo?: string;

  // 판매처로 거른다. 쉼표로 여럿. 합포장 상자는 든 주문 중 하나라도 맞으면 보인다
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter((part) => part.length > 0) : value,
  )
  @IsArray()
  @ArrayMaxSize(salesChannelEnum.enumValues.length)
  @IsIn(salesChannelEnum.enumValues, { each: true })
  channels?: SalesChannel[];

  // 고객 주문 상자(general)와 추가 발송·교환 상자(apart, 별도인쇄건) 중 하나만. 비우면 둘 다
  @IsOptional()
  @IsIn(PREPARATION_KINDS)
  kind?: PreparationKind;
}

// 받는 분 이름이 주소에 남지 않게 검색어는 본문으로만 받는다
export class OutboundPreparationSearchDto extends OutboundPreparationQueryDto {
  // 받는 분 이름 일부 또는 주문번호. 모든 분류에 걸린다
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  keyword: string;
}

export type OutboundPreparationPage = Pick<
  OutboundPreparationQueryDto,
  'bucket' | 'offset' | 'holders' | 'orderedFrom' | 'orderedTo' | 'channels' | 'kind'
> & { search?: PreparationKeywordSearch };

export class BulkShipmentIdsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  shipmentIds: string[];
}

export class PreparationIncomingDto {
  // 이 창고로 오는 이동 지시 잔량과 가장 이른 도착 예정일(YYYY-MM-DD)
  inTransit: number;
  inTransitEta: string | null;
  // 이 창고로 바로 들어오는 발주 잔량과 가장 이른 입고 예정일
  ordered: number;
  orderedEta: string | null;
  // 이 창고로 오는 선적 잔량과 가장 이른 도착 예정일
  inboundShipment: number;
  inboundShipmentEta: string | null;
}

export class PreparationElsewhereDto {
  // 판매하지 않는 창고에 있고 아직 옮기지 않은 수량
  onHand: number;
  // 그쪽으로 들어올 발주 잔량과 가장 이른 예정일
  ordered: number;
  orderedEta: string | null;
}

export class PreparationLineStockDto {
  // 이 줄의 SKU. 보충 제안의 그 상품으로 잇는다
  skuId: string;
  // 이 창고 재고(ON_HAND)와 그중 다른 상자가 잡은 수량
  onHand: number;
  reservedByOthers: number;
  // 아직 어느 상자도 잡지 않은 수량. 곧 자동 예약된다
  available: number;
  // 이 창고에서 이 상품 재고를 아직 못 잡은 수량의 합(이 상자 포함). 들어오는 재고는 이 수량에 오래 기다린 순서로 나뉜다
  waiting: number;
  // 판매 창고가 이 창고 하나일 때만 안다. 모르면 null
  incoming: PreparationIncomingDto | null;
  elsewhere: PreparationElsewhereDto | null;
}

export class PreparationMergeBlockerDto {
  orderNos: string[];
  // waybill: 송장을 이미 뽑음, batch: 출고 배치 작업 중, started: 이미 출고 준비로 넘어감
  reason: 'waybill' | 'batch' | 'started';
}

// 합칠 주문 있음 상자가 함께 합쳐질 묶음(묶음정리 보드의 묶음과 같다)
export class PreparationMergeGroupDto {
  // 개인정보 접속기록의 대상 상자
  shipmentId: string;
  // 묶음을 가리키는 불투명한 값. 같은 값끼리 한 묶음이다
  key: string;
  recipientName: string | null;
  phone: string | null;
  roadAddress: string | null;
  // 묶음에 든 상자 수
  shipmentCount: number;
  memoDiffers: boolean;
  canMergeNow: boolean;
  // 지금 합치지 못하게 막는 상자
  blockers: PreparationMergeBlockerDto[];
}

export class PreparationLineDto {
  name: string;
  qty: number;
  // 이 줄에 잡힌 예약 수량(주문 수량을 넘지 않는다). 주문 수량과의 차이가 «있는 것만 먼저 보내기»에서 기다릴 몫이다.
  reservedQty: number;
  // 상품 대표 이미지 파일 id. 이미지가 없으면 null
  imageFileId?: string | null;
  // 출고불가·부분출고 상자의 모자란 줄만: 재고가 어디에 얼마나 있고 언제 들어오는지
  stock?: PreparationLineStockDto;
}

export class NeedsInfoSkuDto {
  name: string;
  code: string;
  // 배송 프로필이 상품마다 다를 때만
  profileName?: string;
}

export class NeedsInfoIssueDto {
  kind: 'shipping_profile_missing' | 'shipping_profile_mixed' | 'recipient_incomplete' | 'channel_item_unknown';
  // 배송 프로필·쇼핑몰 품목 번호 문제의 상품
  skus?: NeedsInfoSkuDto[];
  // 수령인 정보에서 비어 있는 칸(recipientName·phone·postalCode·roadAddress)
  fields?: string[];
}

export class PreparationDeliveryProfileDto {
  id: string;
  name: string;
}

export class PreparationProfileSplitLineDto {
  id: string;
  lineVersion: number;
  qty: number;
  skuId: string;
  skuName: string;
  skuCode: string;
  // SKU 에 지정된 배송 프로필
  deliveryProfile: PreparationDeliveryProfileDto | null;
}

export class PreparationProfileSplitDto {
  manifestVersion: number;
  lines: PreparationProfileSplitLineDto[];
}

export class PreparationShortPickLineDto {
  name: string;
  locationCode: string;
  shortQty: number;
}

export class PreparationBatchReturnDto {
  batchNumber: string;
  exitedAt: string;
  // 뺀 곳을 고정 사유로 알 수 있을 때만(물류앱 출고 검수·관리자 출고 배치 등). 사람이 적은 사유면 null
  place: string | null;
  reason: string;
  // 살아 있는 송장이 없어 다시 준비하면 새 송장을 받는다
  needsNewWaybill: boolean;
}

export class PreparationRecallReturnDto {
  recalledAt: string;
  // 되돌릴 때 고른 사유. 기록에서 찾지 못하면 null
  reasonCode: string | null;
  reason: string | null;
  // 살아 있는 송장이 없어 다시 준비하면 새 송장을 받는다
  needsNewWaybill: boolean;
}

// 받는 분. 접속기록이 이 칸을 받은 상자만 대상으로 남기게 상자 id 를 함께 싣는다
export class PreparationRecipientDto {
  shipmentId: string;
  name: string;
}

export class PreparationShipmentDto {
  shipmentId: string;
  status: 'draft' | 'planned';
  stockHold?: StockHoldViewDto;
  orderNos: string[];
  // 상자에 든 판매 주문 수. 둘 이상이면 합포장이라 «있는 것만 먼저 보내기»를 거절한다
  orderCount: number;
  // 상자에 든 주문 중 가장 이른 주문일. 판매 주문이 없는 상자(위탁 출고 등)는 null
  orderedAt: string | null;
  // 완전출고 상자만
  recipient?: PreparationRecipientDto;
  itemSummary: string;
  totalQty: number;
  single: boolean;
  reason: string | null;
  // 송장 실패면 운송사 코드. 문의할 때 쓰도록 사유 문장 밖에 둔다
  carrierCode?: string | null;
  lines: PreparationLineDto[];
  // 합칠 주문 있음 상자만: 함께 합쳐질 묶음
  mergeGroup?: PreparationMergeGroupDto;
  split: ShipmentSplitShareDto | null;
  // 결품으로 배치에서 빠져 돌아온 상자면 모자랐던 상품·자리·수량. 분류 안에서 맨 앞에 온다.
  shortPick: PreparationShortPickLineDto[] | null;
  // 출고 배치에서 빠져 돌아온 상자면 언제·어느 배치에서·왜 뺐는지. 결품 상자 다음에 온다.
  batchReturn: PreparationBatchReturnDto | null;
  // 출고를 되돌려 돌아온 상자면 언제·왜 되돌렸는지. 배치에서 빠져 돌아온 상자 다음에 오고, 되돌린 뒤 배치에서 다시 빠졌으면 그 묶음에 함께 싣는다.
  recallReturn: PreparationRecallReturnDto | null;
  // 위탁 업체(3pl) 상자면 그 화주. 자사 상자는 null
  owner: PreparationOwnerDto | null;
  // 별도인쇄건이 된 까닭(추가 발송 사유·교환). 고객 주문 상자는 빈 배열이다
  apartReasons: ApartReason[];
  // 순위 변경으로 재고를 잃은 마지막 기록. 출고불가·부분출고 상자 가운데 우선 상자가 아닌 것에만 싣는다
  stockGiven: StockGivenDto | null;
  // 상자 줄의 출고주문 항목 순위 — 모두 같으면 그 값, 갈리면 mixed
  allocationTier: CombinedAllocationTier;
  // 상자 줄이 속한 출고주문(합포장이면 여럿, 정렬) — 순위 명령의 대상
  fulfillmentOrderIds: string[];
  // 정보 부족 상자만: 고쳐야 할 것 전부(첫 항목이 사유)
  needsInfo?: NeedsInfoIssueDto[];
  // 배송 프로필이 섞인 정보 부족 상자만: 그 자리에서 프로필별로 나누는 데 쓰는 줄(받는 분 정보 없음)
  profileSplit?: PreparationProfileSplitDto;
}

export class PreparationOwnerDto {
  id: string;
  name: string;
}

export class PreparationHolderDto {
  // own(자사) 또는 위탁 화주 id — 필터 값 그대로
  key: string;
  name: string;
  count: number;
}

export class PreparationBucketDto {
  bucket: PreparationBucket;
  count: number;
  singleCount: number;
  multiCount: number;
  shortPickCount: number;
  // 결품 상자를 뺀, 배치에서 빠져 돌아온 상자 수
  batchReturnCount: number;
  // 결품·배치에서 돌아온 상자를 뺀, 출고를 되돌려 돌아온 상자 수
  recallReturnCount: number;
  shipments: PreparationShipmentDto[];
}

export class OutboundPreparationCountsQueryDto {
  @IsUUID()
  warehouseId: string;
}

export class PreparationBucketCountDto {
  bucket: PreparationBucket;
  count: number;
}

// 메뉴 배지처럼 숫자만 쓰는 곳에 준다. 분류는 내역과 같다
export class OutboundPreparationCountsDto {
  warehouseId: string;
  buckets: PreparationBucketCountDto[];
}

export class OutboundPreparationSummaryDto {
  warehouseId: string;
  buckets: PreparationBucketDto[];
  awaitingMatchingCount: number;
  // 분류에 든 상자의 화주별 개수(필터와 무관하게 전부). 화주 필터의 선택지다
  holders: PreparationHolderDto[];
  // 다른 조건은 맞는데 시작일보다 오래돼 빠진 송장 출력 대상 상자 수
  beforeRangeCount: number;
  // 아래 셋은 완전출고·부분출고·출고불가 상자만 센다
  // 탭마다의 장수. 고른 탭과 상관없이 다른 조건으로 센다
  kindCounts: PreparationKindCountsDto;
  // 판매처별 장수. 고른 판매처와 상관없이 다른 조건으로 센다. 합포장 상자는 든 판매처마다 센다
  channelCounts: PreparationChannelCountDto[];
  // 보이는 상자의 주문일(한국 날짜)별 장수, 날짜순
  dateCounts: PreparationDateCountDto[];
  // 검색어를 어디까지 찾았나. order_no: 받는 분을 볼 권한이 없어 주문번호로만. 검색어가 없으면 싣지 않는다
  keywordScope?: 'full' | 'order_no';
}

export class PreparationKindCountsDto {
  general: number;
  apart: number;
}

export class PreparationChannelCountDto {
  channel: SalesChannel;
  ready: number;
  partial: number;
  unavailable: number;
}

export class PreparationDateCountDto {
  date: string;
  count: number;
}
